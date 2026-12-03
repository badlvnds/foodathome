# Food at Home · Еда дома

Shared kitchen inventory for two: what's in the fridge, freezer, pantry and household shelf, a shopping list, and receipt photos read by Claude. Russian and Spanish.

- `web/` — the app (installable PWA), published by GitHub Pages: https://badlvnds.github.io/foodathome/
- `supabase/migrations/` — tables and access rules (each household sees only its own data)
- `supabase/functions/ai/` — reads receipts and names typed items; holds the Anthropic key
- `.github/workflows/deploy.yml` — on every push: updates the database, the function and the site

Repository secrets used by the workflow: `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `ANTHROPIC_API_KEY`.
