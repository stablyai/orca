# Real-app smoke

Checks the installed, running Quibo.app over CDP. Run it after each build of `main`.

```sh
# 1. Quit Quibo, then open the new build with its CDP port (-g keeps it in the background)
open -g ~/Applications/Quibo.app --args --remote-debugging-port=9229 --remote-debugging-address=127.0.0.1

# 2. Check it
pnpm smoke:real-app --app ~/Applications/Quibo.app
```

It can run right after the launch. The checks start once the shell is loaded and has stayed so, without a reload, for 5 seconds. If that takes longer than `--timeout-ms` (30 seconds) plus those 5, the run fails with what was missing. A reload after that point fails “No Orca tips”.

`--app` fails the run if the port belongs to another Quibo, such as an older one in `/Applications`.

| Check        | Passes when                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home         | Home renders, with no console error then, while the shell was loading, or in the page's first 30 s                                                                              |
| Workers      | Home, sidebar, Agents badge and status bar all show the live count: running engine agents or open sessions, whichever is higher. An agent that waits for a person is in neither |
| Agents       | every terminal pane has a dark background                                                                                                                                       |
| Top bar      | it is `-webkit-app-region: drag`, at least 40 px of it is free to drag, and the window moves 12 px and back                                                                     |
| Factory      | for the selected organisation, Board, Runs, Costs, Self-evals and Health each get selected, stop loading and show data or a known empty or “needs a newer version” state        |
| Tasks        | every task on the first page Notion returns is listed, with no error                                                                                                            |
| No Orca tips | from start to end, none of Orca's own tips, tours, intro cards or star prompt appears, even for a moment                                                                        |

A console error during any check fails that check. A check that cannot run is a `SKIP` with its reason, for example when no session is open or no Notion-backed organisation exists. The move is scripted, so it does not simulate a mouse drag.

A Factory failure names each tab that failed. An engine or computer that is offline or cannot be read counts as an error, also when it is only one of those in All Machines. Problems that Health finds with good data, such as low disk space, do not. The smoke only selects the tabs: it presses nothing in them, so it never starts a paid agent (Evaluate, Make diagrams).

## Open dialogs

A modal dialog covers the window, so the top bar cannot be dragged under it.

The smoke clicks nothing in it. A check that fails while it is open says `a dialog is open: <title>`. Close it yourself and run the smoke again.

## Orca announcements

Only Quibo's own notes may show, so the smoke reports Orca's instead of closing them. `announcements.mjs` lists them; tip dialogs are matched by title, in every language and with either app name. If an Orca sync renames one, the check fails and asks for the list to be updated. A new one must be added to the list by hand.

## Results

Exit code `0`: nothing failed. `1`: a check failed. `2`: the smoke could not run.

`report.json` and a screenshot of each failed check go to a new private temporary folder, or to `--out-dir <dir>`. **They show your real data: do not commit them or attach them to an issue or PR.**

## While it runs

It changes screens in the app you have open, so leave the app alone for a few seconds and do not start a second run: either can move it off the screen being checked. It never focuses the window, starts agents or edits tasks, and it returns to the section and organisation you had open.

For seeded data instead of your own, use `pnpm smoke:cdp`.
