import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  calendarLessonsForStudent,
  calendarUpcomingLessonsForStudent,
  selfCheckSummaryForStudent,
} from "./student-learning";

type StudentRow = {
  id: string;
  display_name: string;
  material_path: string;
};

type AdminStudentRow = StudentRow & {
  visit_count: number;
  visits_30d: number;
  last_visit_at: string | null;
};

type ProfileRow = {
  payload_json: string;
};

type Principal = {
  email: string;
  student: StudentRow | null;
  isAdmin: boolean;
};

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const MAIN_HOSTS = new Set(["vojtechsteidl.eu", "www.vojtechsteidl.eu"]);
const PORTAL_HOST = "portal.vojtechsteidl.eu";
const PORTAL_PREFIX = "/student-portal";
const ADMIN_STUDENT_COOKIE = "portal_admin_student";

function securityHeaders(headers = new Headers()): Headers {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return headers;
}

function privateHeaders(headers = new Headers()): Headers {
  securityHeaders(headers);
  headers.set("Cache-Control", "private, no-store, max-age=0");
  headers.set("Pragma", "no-cache");
  headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return headers;
}

function json(body: unknown, status = 200): Response {
  const headers = privateHeaders();
  headers.set("Content-Type", "application/json; charset=utf-8");
  return Response.json(body, { status, headers });
}

function plain(message: string, status: number): Response {
  const headers = privateHeaders();
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(message, { status, headers });
}

function html(body: string, status = 200): Response {
  const headers = privateHeaders();
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(body, { status, headers });
}

function validateAccessConfig(env: Env): void {
  if (
    !env.TEAM_DOMAIN?.startsWith("https://") ||
    env.TEAM_DOMAIN.includes("REPLACE-ME") ||
    !env.POLICY_AUD ||
    env.POLICY_AUD.startsWith("REPLACE_")
  ) {
    throw new RequestError(503, "Access configuration is incomplete.");
  }
}

async function authenticatedEmail(
  request: Request,
  env: Env,
): Promise<string> {
  validateAccessConfig(env);

  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) {
    throw new RequestError(403, "Authentication required.");
  }

  try {
    const jwks = createRemoteJWKSet(
      new URL(`${env.TEAM_DOMAIN}/cdn-cgi/access/certs`),
    );
    const { payload } = await jwtVerify(token, jwks, {
      issuer: env.TEAM_DOMAIN,
      audience: env.POLICY_AUD,
    });

    if (typeof payload.email !== "string" || !payload.email.trim()) {
      throw new RequestError(403, "Authenticated identity has no email.");
    }

    return payload.email.trim().toLowerCase();
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(403, "Invalid authentication token.");
  }
}

async function studentForEmailOrNull(
  email: string,
  env: Env,
): Promise<StudentRow | null> {
  return env.DB.prepare(
    `SELECT id, display_name, material_path
       FROM students
      WHERE email = ?1 COLLATE NOCASE
        AND enabled = 1
      LIMIT 1`,
  )
    .bind(email)
    .first<StudentRow>();
}

async function studentForEmail(
  email: string,
  env: Env,
): Promise<StudentRow> {
  const student = await studentForEmailOrNull(email, env);
  if (!student) {
    throw new RequestError(403, "This account is not assigned to a student.");
  }
  return student;
}

async function studentForId(
  id: string,
  env: Env,
): Promise<StudentRow> {
  const student = await env.DB.prepare(
    `SELECT id, display_name, material_path
       FROM students
      WHERE id = ?1
        AND enabled = 1
      LIMIT 1`,
  )
    .bind(id)
    .first<StudentRow>();

  if (!student) {
    throw new RequestError(404, "Student was not found.");
  }

  return student;
}

async function authenticatedPrincipal(
  request: Request,
  env: Env,
): Promise<Principal> {
  const email = await authenticatedEmail(request, env);
  const student = await studentForEmailOrNull(email, env);

  if (student) {
    return { email, student, isAdmin: false };
  }

  const administrator = await env.DB.prepare(
    `SELECT email
       FROM portal_admins
      WHERE email = ?1 COLLATE NOCASE
        AND enabled = 1
      LIMIT 1`,
  )
    .bind(email)
    .first<{ email: string }>();

  if (!administrator) {
    throw new RequestError(403, "This account is not authorized for the student portal.");
  }

  return { email, student: null, isAdmin: true };
}

async function authenticatedStudent(
  request: Request,
  env: Env,
): Promise<StudentRow> {
  const email = await authenticatedEmail(request, env);
  return studentForEmail(email, env);
}

function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function selectedAdminStudent(
  request: Request,
  env: Env,
): Promise<StudentRow> {
  const id = cookieValue(request, ADMIN_STUDENT_COOKIE);
  if (!id) {
    throw new RequestError(400, "Select a student from the administrator overview.");
  }
  return studentForId(id, env);
}

async function profileForStudent(
  student: StudentRow,
  env: Env,
  adminView = false,
): Promise<Response> {
  const [row, calendarLessons, calendarUpcomingLessons, selfCheckSummary] = await Promise.all([
    env.DB.prepare(
      `SELECT payload_json
         FROM student_profiles
        WHERE student_id = ?1
        LIMIT 1`,
    )
      .bind(student.id)
      .first<ProfileRow>(),
    calendarLessonsForStudent(student.id, env),
    calendarUpcomingLessonsForStudent(student.id, env),
    selfCheckSummaryForStudent(student.id, env),
  ]);

  if (!row) {
    throw new RequestError(404, "Student profile was not found.");
  }

  let profile: Record<string, unknown>;
  try {
    profile = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    throw new RequestError(500, "Student profile data is invalid.");
  }

  const historicalOffsetValue = Number(profile.historicalLessonCountOffset);
  const historicalLessonCountOffset = Number.isFinite(historicalOffsetValue)
    ? Math.max(0, Math.round(historicalOffsetValue))
    : 0;
  const externalLessons = calendarLessons.map((lesson) => ({
    id: lesson.google_event_id,
    googleEventId: lesson.google_event_id,
    date: lesson.lesson_date,
    title: "Doučování",
    startsAt: lesson.starts_at,
    endsAt: lesson.ends_at,
    durationHours: Number(lesson.duration_minutes) / 60,
    source: "google_calendar",
  }));
  const upcomingLessons = calendarUpcomingLessons.map((lesson) => ({
    id: lesson.google_event_id,
    googleEventId: lesson.google_event_id,
    date: lesson.starts_at.slice(0, 10),
    title: "Doučování",
    start: lesson.starts_at,
    end: lesson.ends_at,
    durationHours: Number(lesson.duration_minutes) / 60,
    source: "google_calendar",
  }));

  // Resolve an exceptional payment amount from the authenticated identity.
  // Do not put a student's plaintext name or email in the public repository.
  const paymentIdentityHashes = new Set([
    "f238f0b49eff04ec192ca8f4bafe11244d30ba64d3d12c6e75e78cf112f529e9",
    "3170f4c12b736416051ea41c2e22abac8a16d052cc6f1b294b2829ab49100a31",
    "85514f9d844c903e57f53d8d8e69f751c63708d5a220c0dd7839e069b007b2ac",
    "1ff2df4aebe148953143cc2ff6aac507e2c4c5538b6c0f5dbae58b5741898c82",
  ]);
  async function matchesPaymentIdentity(value: unknown): Promise<boolean> {
    const normalized = String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z]/g, "");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return paymentIdentityHashes.has(hex);
  }
  const paymentNames = await env.DB.prepare(
    `SELECT t.display_name FROM student_tutoring_links l
      JOIN tutoring_students t ON t.id = l.tutoring_student_id
      WHERE l.student_id = ?1`
  ).bind(student.id).all<{ display_name: string }>();
  const paymentIdentities = [student.id, student.display_name, profile.studentName,
    ...(paymentNames.results ?? []).map((row) => row.display_name)];
  const paymentAmountOverride = (await Promise.all(paymentIdentities.map(matchesPaymentIdentity))).some(Boolean) ? 600 : null;

  return json({
    ...profile,
    paymentAmountOverride,
    externalLessons,
    calendarUpcomingLessons: upcomingLessons,
    completedLessonsCount: historicalLessonCountOffset + externalLessons.length,
    completedLessonMinutes: calendarLessons.reduce(
      (sum, lesson) => sum + Number(lesson.duration_minutes),
      0,
    ),
    selfCheckSummary,
    studentId: student.id,
    adminView,
  });
}

async function recordStudentVisit(studentId: string, env: Env): Promise<void> {
  const activeVisit = await env.DB.prepare(
    `UPDATE student_portal_visits
        SET last_seen_at = CURRENT_TIMESTAMP
      WHERE id = (
        SELECT id
          FROM student_portal_visits
         WHERE student_id = ?1
           AND last_seen_at >= datetime('now', '-30 minutes')
         ORDER BY last_seen_at DESC
         LIMIT 1
      )`,
  ).bind(studentId).run();

  if (activeVisit.meta.changes === 0) {
    await env.DB.prepare(
      `INSERT INTO student_portal_visits (student_id)
       VALUES (?1)`,
    ).bind(studentId).run();
  }
}

async function profileResponse(
  request: Request,
  env: Env,
  allowAdmin = false,
): Promise<Response> {
  if (!allowAdmin) {
    const student = await authenticatedStudent(request, env);
    await recordStudentVisit(student.id, env);
    return profileForStudent(student, env, false);
  }

  const principal = await authenticatedPrincipal(request, env);
  if (principal.student) {
    await recordStudentVisit(principal.student.id, env);
    return profileForStudent(principal.student, env, false);
  }

  const student = await selectedAdminStudent(request, env);
  return profileForStudent(student, env, true);
}

function requestForAsset(request: Request, pathname: string): Request {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = pathname;
  assetUrl.search = "";
  return new Request(assetUrl.toString(), request);
}

async function protectedAsset(
  request: Request,
  env: Env,
  pathname = new URL(request.url).pathname,
): Promise<Response> {
  const response = await env.ASSETS.fetch(requestForAsset(request, pathname));
  const headers = privateHeaders(new Headers(response.headers));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function withAdminStudentCookie(response: Response, studentId: string): Response {
  const headers = new Headers(response.headers);
  headers.append(
    "Set-Cookie",
    `${ADMIN_STUDENT_COOKIE}=${encodeURIComponent(studentId)}; Path=${PORTAL_PREFIX}/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict`,
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function adminStudentRedirect(studentId: string): Response {
  const headers = privateHeaders();
  headers.set("Location", `${PORTAL_PREFIX}/`);
  return withAdminStudentCookie(
    new Response(null, { status: 302, headers }),
    studentId,
  );
}

async function materialResponse(
  request: Request,
  env: Env,
  portalPrefixed: boolean,
  allowAdmin = false,
): Promise<Response> {
  const principal = allowAdmin
    ? await authenticatedPrincipal(request, env)
    : { email: "", student: await authenticatedStudent(request, env), isAdmin: false };

  const student = principal.student || (allowAdmin
    ? await selectedAdminStudent(request, env)
    : null);

  if (!student) {
    throw new RequestError(403, "Student access is required.");
  }

  const pathname = new URL(request.url).pathname;
  const materialPath = portalPrefixed
    ? pathname.slice(PORTAL_PREFIX.length)
    : pathname;
  const match = materialPath.match(/^\/Materials\/([^/]+)\//i);

  if (!match) {
    throw new RequestError(404, "Material was not found.");
  }

  const requestedPath = decodeURIComponent(match[1]).toLowerCase();
  if (requestedPath !== student.material_path.toLowerCase()) {
    throw new RequestError(403, "This material belongs to another account.");
  }

  return protectedAsset(request, env, materialPath);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[character] || character);
}

function formatVisitDate(value: string | null): string {
  if (!value) return "Zatím bez návštěvy";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "Neznámé datum";
  return new Intl.DateTimeFormat("cs-CZ", {
    timeZone: "Europe/Prague",
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

async function adminLandingResponse(
  request: Request,
  env: Env,
): Promise<Response> {
  const principal = await authenticatedPrincipal(request, env);
  if (!principal.isAdmin) {
    throw new RequestError(403, "Administrator access is required.");
  }

  const result = await env.DB.prepare(
    `SELECT s.id,
            s.display_name,
            s.material_path,
            COUNT(v.id) AS visit_count,
            COALESCE(SUM(
              CASE WHEN v.started_at >= datetime('now', '-30 days') THEN 1 ELSE 0 END
            ), 0) AS visits_30d,
            MAX(v.last_seen_at) AS last_visit_at
       FROM students s
       LEFT JOIN student_portal_visits v ON v.student_id = s.id
      WHERE s.enabled = 1
      GROUP BY s.id, s.display_name, s.material_path
      ORDER BY s.display_name COLLATE NOCASE`,
  ).all<AdminStudentRow>();
  const students = result.results || [];

  const cards = students.length
    ? students.map((student) => `
        <a class="student-card" href="${PORTAL_PREFIX}/admin/view/${encodeURIComponent(student.id)}">
          <strong>${escapeHtml(student.display_name)}</strong>
          <div class="stats" aria-label="Statistika návštěv">
            <span><b>${Number(student.visit_count) || 0}</b> celkem</span>
            <span><b>${Number(student.visits_30d) || 0}</b> za 30 dní</span>
          </div>
          <small>Poslední návštěva: ${escapeHtml(formatVisitDate(student.last_visit_at))}</small>
          <span class="open">Otevřít studentskou zónu</span>
        </a>
      `).join("")
    : `<p class="empty">V databázi nejsou žádní aktivní studenti.</p>`;

  return html(`<!DOCTYPE html>
<html lang="cs">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Administrace | Studentský portál</title>
  <style>
    :root{font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#102a43;background:#f4f7fb}
    *{box-sizing:border-box}body{margin:0}.wrap{width:min(920px,calc(100% - 32px));margin:0 auto;padding:56px 0}
    .top{display:flex;justify-content:space-between;gap:20px;align-items:center;margin-bottom:28px}.eyebrow{font-size:12px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:#2563eb}
    h1{margin:6px 0 8px;font-size:clamp(28px,5vw,44px);letter-spacing:-.04em}.copy{margin:0;color:#627d98}.logout{color:#334e68;text-decoration:none;font-weight:700}
    .notice{margin:24px 0;padding:14px 16px;border:1px solid #bfdbfe;border-radius:12px;background:#eff6ff;color:#1e3a5f;font-size:14px}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}.student-card{display:flex;min-height:190px;padding:20px;flex-direction:column;border:1px solid #d9e2ec;border-radius:16px;background:#fff;color:inherit;text-decoration:none;box-shadow:0 8px 24px rgba(15,23,42,.06);transition:.18s ease}
    .student-card:hover{border-color:#93c5fd;transform:translateY(-2px)}.student-card>strong{font-size:19px}.stats{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:18px 0 10px}.stats span{display:flex;flex-direction:column;margin:0;padding:9px 10px;border-radius:10px;background:#f4f7fb;color:#627d98;font-size:12px;font-weight:700}.stats b{color:#102a43;font-size:20px}.student-card small{color:#627d98}.student-card .open{margin-top:auto;padding-top:17px;color:#2563eb;font-size:14px;font-weight:700}.empty{padding:20px;background:#fff;border-radius:14px}
  </style>
</head>
<body>
  <main class="wrap">
    <div class="top">
      <div><div class="eyebrow">Administrátor</div><h1>Studentské zóny</h1><p class="copy">Vyber studenta, jehož portál chceš zkontrolovat.</p></div>
      <a class="logout" href="/cdn-cgi/access/logout">Odhlásit</a>
    </div>
    <div class="notice">Návštěva se započítá po alespoň 30 minutách neaktivity. Administrátorské náhledy se nepočítají a zůstávají read-only vůči D1; změny checkboxů úkolů se ukládají pouze lokálně v tomto prohlížeči.</div>
    <section class="grid">${cards}</section>
  </main>
</body>
</html>`);
}

async function mainDomainPortal(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (url.pathname === "/student-portal.html") {
    return Response.redirect("https://vojtechsteidl.eu/student-portal/", 301);
  }

  if (url.pathname === PORTAL_PREFIX) {
    return Response.redirect("https://vojtechsteidl.eu/student-portal/", 301);
  }

  if (
    url.pathname === `${PORTAL_PREFIX}/admin` ||
    url.pathname === `${PORTAL_PREFIX}/admin/`
  ) {
    return adminLandingResponse(request, env);
  }

  const adminViewMatch = url.pathname.match(
    new RegExp(`^${PORTAL_PREFIX}/admin/view/([^/]+)$`),
  );
  if (adminViewMatch) {
    const principal = await authenticatedPrincipal(request, env);
    if (!principal.isAdmin) {
      throw new RequestError(403, "Administrator access is required.");
    }

    const studentId = decodeURIComponent(adminViewMatch[1]);
    const student = await studentForId(studentId, env);
    return adminStudentRedirect(student.id);
  }

  if (url.pathname === `${PORTAL_PREFIX}/`) {
    const principal = await authenticatedPrincipal(request, env);
    if (principal.student) {
      return protectedAsset(request, env, "/student-portal.html");
    }

    const selectedId = cookieValue(request, ADMIN_STUDENT_COOKIE);
    if (!selectedId) {
      return adminLandingResponse(request, env);
    }

    await studentForId(selectedId, env);
    return protectedAsset(request, env, "/student-portal.html");
  }

  if (url.pathname === `${PORTAL_PREFIX}/api/profile`) {
    if (request.method !== "GET") return plain("Method not allowed", 405);
    return profileResponse(request, env, true);
  }

  if (url.pathname.startsWith(`${PORTAL_PREFIX}/api/`)) {
    return plain("Not found", 404);
  }

  if (new RegExp(`^${PORTAL_PREFIX}/Materials/`, "i").test(url.pathname)) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return plain("Method not allowed", 405);
    }
    return materialResponse(request, env, true, true);
  }

  if (url.pathname.startsWith(`${PORTAL_PREFIX}/assets/student-`)) {
    await authenticatedPrincipal(request, env);
    const assetPath = url.pathname.slice(PORTAL_PREFIX.length);
    return protectedAsset(request, env, assetPath);
  }

  return plain("Not found", 404);
}

async function legacyPortalHost(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (url.pathname === "/" || url.pathname === "/student-portal.html") {
    return Response.redirect("https://vojtechsteidl.eu/student-portal/", 301);
  }

  if (url.pathname.startsWith("/students/")) {
    return plain("Not found", 404);
  }

  if (url.pathname === "/api/profile") {
    if (request.method !== "GET") return plain("Method not allowed", 405);
    return profileResponse(request, env, false);
  }

  if (url.pathname.startsWith("/api/")) {
    return plain("Not found", 404);
  }

  if (/^\/Materials\//i.test(url.pathname)) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return plain("Method not allowed", 405);
    }
    return materialResponse(request, env, false, false);
  }

  if (url.pathname.startsWith("/assets/student-")) {
    await authenticatedStudent(request, env);
    return protectedAsset(request, env);
  }

  return plain("Not found", 404);
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (MAIN_HOSTS.has(url.hostname) && url.pathname.startsWith(PORTAL_PREFIX)) {
        return mainDomainPortal(request, env, url);
      }

      if (url.hostname === PORTAL_HOST) {
        return legacyPortalHost(request, env, url);
      }

      return plain("Not found", 404);
    } catch (error) {
      if (error instanceof RequestError) {
        console.warn(
          JSON.stringify({
            event: "request_denied",
            status: error.status,
            path: url.pathname,
          }),
        );
        return plain(
          error.status >= 500 ? "Service unavailable" : error.message,
          error.status,
        );
      }

      console.error(
        JSON.stringify({
          event: "unexpected_error",
          path: url.pathname,
        }),
      );
      return plain("Internal server error", 500);
    }
  },
} satisfies ExportedHandler<Env>;
