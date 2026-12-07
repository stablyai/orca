# Italian (it) UI Glossary and Style

Catalog: `src/renderer/src/i18n/locales/it.json` (desktop) and `mobile/src/i18n/locales/it.json` (mobile). Missing keys fall back to English at runtime. System detection maps `it`, `it-IT`, `it-CH` and POSIX tags such as `it_IT.UTF-8` to `it`.

## Voice

- When a sentence must address the user, use informal `tu` consistently (`puoi`, `il tuo`). Never use `Lei`.
- Buttons, menu items and commands use the imperative: `Apri`, `Salva`, `Elimina`, `Rimuovi`, `Riprova`, `Annulla`.
- Confirmations are infinitive questions: `Scartare le modifiche?`, `Associare a questo computer?`
- Italian has no title case. Capitalize the first word and proper names only, even when the English label uses title case. Keep brand names and acronyms as written.
- A clause that continues a sentence starts lowercase, as in English. Clause joiners are `, ` and ` e ` (no serial comma).
- Labels have no final period. Use `…`, not `...`. Keep backticks and code quoting as in the source.
- Plurals use the CLDR categories `_one`, `_many` and `_other`. `_many` repeats the `_other` text. Keep `{{count}}` wherever the English form has it.
- iOS permission strings say why Orca needs access, in a declarative sentence (`Orca usa la fotocamera per…`), not `Consenti…`.

## Terms

| English                   | Italian                                              | Note                                                             |
| ------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------- |
| workspace (Orca)          | l’area di lavoro, le aree di lavoro                  |                                                                  |
| workspace (Slack, Linear) | il workspace                                         | Another product’s term.                                          |
| worktree                  | il worktree                                          | Distinct from workspace.                                         |
| hook / secret             | l’hook / il segreto, i segreti                       |                                                                  |
| agent                     | l’agente, gli agenti                                 | No English `agent` in prose.                                     |
| pair / pairing / paired   | associare (`associa`) / l’associazione / associato/a | `associare a`, not `associare con`. Re-pair: `associa di nuovo`. |
| API rate allowance        | la quota API                                         | GitHub, GitLab and Settings.                                     |
| over the limit            | `Oltre il limite ×{{count}}`                         | Webhook budget badge.                                            |
| merge queue               | la coda di merge                                     |                                                                  |
| discard (changes)         | scartare                                             | Never `ignorare`: the action destroys changes.                   |

Do not translate placeholders (`{{value0}}`), markup, commands, flags, schemes, domains, or labels that belong to another product’s UI. Example paths and sample host names in input placeholders may be localized when the command around them stays unchanged.

## Credits and licences

The Italian translation was contributed by matteoeusebi in #59318. Ebbop’s Italian work in #23399 was reviewed as a reference.

### A. orca-italiano

Desktop strings that match or were adapted from [orca-italiano](https://github.com/matteoeusebi/orca-italiano/tree/60f48f2eefc39a35c85f1ceefb236d42ef8bb78c) at commit `60f48f2eefc39a35c85f1ceefb236d42ef8bb78c` are distributed under its MIT licence, shipped verbatim at `resources/licenses/orca-italiano/LICENSE` (Copyright (c) 2026 matteoeusebi).

### B. Strings written for Orca

Strings for keys with no contributed translation were written for this repository from the English catalog. Italian-only `_many` forms repeat the `_other` text.
