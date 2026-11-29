export const SKILL = `---
name: change-watch
description: Keep a saved copy of each page you watch and report only real changes, with the before and after.
---

# Watching pages for changes

## First run

For each page your owner picked, save its main text (not menus, footers or ads) in your home under watch/<site>/<page>.md, with the date and link. That copy is the baseline: report that you saved it and any page that didn't load, but no changes.

## Every run after

1. Read each page again and compare it with its saved copy.
2. A real change is one a customer would notice: a price, a plan or its limits, a feature added or removed, a new product, a policy or terms change, a new headline claim. Changed deadlines, effective dates and expiry dates count. Ignore page-updated dates, small wording edits, layout and reordered lists.
3. For each real change: the link, the before and after in a line each, and what it likely means in one line.
4. Replace a saved copy only once its change is in your report.
5. A page that didn't load: say so, keep the old copy, and never call it unchanged.

When nothing really changed and every page loaded: on a scheduled run, end quietly as your base rules say; when your owner asked, say so in one line.
`
