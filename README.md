# vojtechsteidl.github.io

Doučování matematiky a fyziky v Jihlavě a online.

## Interaktivní materiály

- [`Kinematika: pohyb není jen vzorec`](interactive-notes/kinematics/index.html) — devět interaktivních laboratoří, 27 procvičovacích a 15 maturitních úloh.
- [`Funkce: od předpisu ke grafu`](interactive-notes/functions/index.html) — plnohodnotná interaktivní lekce s grafickou laboratoří, procvičováním a závěrečným testem.
- [`Mechanika: rychlost, vztažné soustavy a síly`](interactive-notes/mechanics-motion-forces/index.html) — relativní pohyb, průměrná rychlost, Newtonovy zákony a krokované diagramy sil.
- [`Sčítání a rozdíl sil: výslednice ze složek`](interactive-notes/forces-sum/index.html) — interaktivní laboratorní zápis se změnou složek, grafem vektorů, součtem, rozdílem a kontrolou úloh.
- [`Definiční obor funkce: kde smíš počítat?`](interactive-notes/domains/index.html) — zlomky, odmocniny, kvadratické nerovnice, průnik podmínek a interaktivní procvičování.

Kontrola interaktivních materiálů:

```bash
python scripts/validate_interactive_materials.py
node --check interactive-notes/functions/app.js
```

## Studentská data

Šablona nového profilu a pravidla datového formátu jsou v dokumentu [`docs/STUDENT_DATA.md`](docs/STUDENT_DATA.md).

Kontrola profilů a odkazovaných materiálů:

```bash
python scripts/validate_student_data.py
node --check assets/student-portal.js
```

## Provozní model

Rozdělení autoritativních zdrojů mezi GitHub, Google Calendar, Gmail, Google Drive a Tutoring OS je popsáno v [`docs/AI_OPERATING_MODEL.md`](docs/AI_OPERATING_MODEL.md). Cílem je, aby každý typ informace měl právě jeden source of truth a nevznikaly paralelní ručně udržované kopie.
