PRAGMA foreign_keys = ON;

-- Map the verified existing recurring calendar series to its existing portal
-- identity. No names, email addresses, or calendar feed credentials are needed.
CREATE TABLE IF NOT EXISTS tutoring_calendar_series_students (
  series_id TEXT NOT NULL,
  tutoring_student_id TEXT NOT NULL,
  PRIMARY KEY (series_id, tutoring_student_id),
  FOREIGN KEY (tutoring_student_id) REFERENCES tutoring_students(id) ON DELETE CASCADE
);

UPDATE tutoring_students
   SET active = 1,
       hourly_rate = 600,
       updated_at = CURRENT_TIMESTAMP
 WHERE id = 'jakuby'
   AND EXISTS (
       SELECT 1
         FROM student_tutoring_links AS link
         JOIN students AS portal ON portal.id = link.student_id
        WHERE link.tutoring_student_id = tutoring_students.id
          AND portal.id = 'jakuby'
          AND portal.enabled = 1
   );

INSERT OR IGNORE INTO tutoring_calendar_series_students
  (series_id, tutoring_student_id)
SELECT '7mttk2qmiqo4qqcmmokq8vjivq', link.tutoring_student_id
  FROM student_tutoring_links AS link
  JOIN students AS portal ON portal.id = link.student_id
  JOIN tutoring_students AS tutoring ON tutoring.id = link.tutoring_student_id
 WHERE portal.id = 'jakuby'
   AND portal.enabled = 1
   AND tutoring.id = 'jakuby';
