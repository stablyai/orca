# Italian (it) UI Glossary and Style

Catalog: `src/renderer/src/i18n/locales/it.json`. Missing keys fall back to English at runtime. System detection maps `it`, `it-IT`, `it-CH` and POSIX tags such as `it_CH.UTF-8` to `it`.

## Voice

- Avoid addressing the user. Prefer neutral phrasing: `Seleziona il branch`, `Nessun worktree trovato`, `Impossibile salvare il file.`
- When a sentence must address the user, use informal `tu` consistently (`tuo`, `ti`), lowercase. Never use `Lei`.
- Buttons, menu items and commands use the informal imperative, as in VS Code: `Apri`, `Salva`, `Elimina`, `Rimuovi`, `Riprova`, `Annulla`. Phone instructions use it too: `Tocca`, `Scorri`.
- Failures: `Impossibile caricare …` in sentences, `Caricamento non riuscito` in short labels.
- Confirmations are impersonal questions: `Chiudere la finestra?`, `Eliminare il worktree?`
- Italian has no title case. Capitalize the first word only (and proper nouns), even when the English label uses title case. Keep brand names and acronyms as written.
- Labels have no final period. Use `…`, not `...`. Use Italian quotes `«…»` in prose; keep backticks and code quoting as in the source.
- English terms kept in Italian stay invariable in the plural (`i worktree`, `i branch`, `i commit`) and take the article of the Italian word they stand for.
- Italian strings run about 20% longer than English. Prefer the shorter natural wording for buttons, tabs and badges, but never drop meaning.
- Plurals: CLDR gives Italian `one`, `many` and `other`. Translate `_one` and `_other`; `_many` has the same text as `_other`. Keep `{{count}}` wherever the English form has it.

## Terms

Keep Git and developer terms that Italian developers use in English.

| English                       | Italian                                | Note                                                        |
| ----------------------------- | -------------------------------------- | ----------------------------------------------------------- |
| worktree                      | worktree (m.)                          | Distinct from workspace.                                    |
| workspace                     | spazio di lavoro                       |                                                             |
| repository / repo             | repository / repo (m.)                 |                                                             |
| branch / base branch          | branch (m.) / branch di base           |                                                             |
| commit                        | commit (m.); verb `eseguire il commit` |                                                             |
| pull request / PR             | pull request (f.) / PR                 |                                                             |
| merge, rebase, diff           | merge, rebase, diff                    | Verbs: `eseguire il merge`, `eseguire il rebase`.           |
| Merged (state)                | unita (PR) / unito (workspace, branch) | Agrees with the noun it labels.                             |
| push / pull / fetch           | push / pull / fetch                    | Verbs: `eseguire il push`, `eseguire il pull`.              |
| issue                         | issue (f.)                             |                                                             |
| token                         | token (m.)                             |                                                             |
| prompt                        | prompt (m.)                            |                                                             |
| log                           | log (m.)                               |                                                             |
| plugin / skill / shell / host | plugin / skill / shell / host          | All stay in English.                                        |
| agent                         | agente                                 |                                                             |
| terminal                      | terminale                              |                                                             |
| tab                           | scheda                                 | The keyboard key stays `Tab`.                               |
| pane / panel                  | riquadro / pannello                    | Split pane: `Dividi riquadro`. Keep the two terms distinct. |
| sidebar                       | barra laterale                         |                                                             |
| settings                      | Impostazioni                           |                                                             |
| pair (phone)                  | associare                              |                                                             |
| tap (phone)                   | tocca                                  |                                                             |

Do not translate placeholders (`{{value0}}`), markup, commands, paths, keyboard keys, or labels that belong to another product's UI.
