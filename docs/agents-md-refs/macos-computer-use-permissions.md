# macOS computer-use permissions

Read this before changing how `Orca Computer Use.app` is started, copied, or asked for its
permissions. Background: issue [#67463](https://github.com/stablyai/orca/issues/67463).

## Whose grant macOS checks

The helper ships inside Orca.app and Orca starts it, so macOS can judge it as either app. Measured on
macOS 27.3.1:

| The helper runs            | Accessibility is checked for | Screen Recording is checked for |
| :------------------------- | :--------------------------- | :------------------------------ |
| as started by Orca         | Orca.app                     | Orca.app                        |
| as itself, inside Orca.app | the helper                   | Orca.app                        |
| as itself, from a copy     | the helper                   | the helper                      |

- As started, macOS judges the app that is responsible for the process. That is Orca.app, or the
  terminal if `orca serve` was run in one.
- "As itself" means started with `responsibility_spawnattrs_setdisclaim` and marked with
  `ORCA_COMPUTER_USE_SELF_RESPONSIBLE`. Accessibility then goes by the helper's own app, but Screen
  Recording by the outermost app around it. So a Screen Recording grant to "Orca Computer Use" only
  works for a copy outside Orca.app.

## Which one the agent uses

The helper process that carries out `orca computer` commands (`--agent`, called the agent below) decides
when it starts, and re-executes in place so its PID stays the same. It takes the first row of the table
that has both permissions. If none has, it runs as started if that gives it Accessibility, otherwise as
itself inside Orca.app.

- So the copy is only used once it has reported both permissions, and setups that work with Orca.app's own
  Screen Recording stay inside Orca.app.
- One combination can't work: only Accessibility on Orca.app and only Screen Recording on the helper.
- Behind the lock screen macOS reports a granted Accessibility as missing, so the agent stays as started.

To judge the last two rows, the agent runs `--permission-status` in a new process. Setup and Settings use
the same check. It answers from inside Orca.app if Orca.app has Screen Recording or there is no usable
copy, otherwise from the copy, so the Accessibility it reports is always the helper's own. macOS can answer
a new process with "unknown" at first, which reads as a denial but isn't kept (#13025), so the check asks
about Orca.app again before it reports one.
`helperAppPath` is the app that answered. Setup has to open that one: opened from inside Orca.app, it
requests Screen Recording for Orca.app.

## The copy

`HelperCopy.swift` keeps one copy at `userData/computer-use-host/app.noindex/Orca Computer Use.app`.

- The path is fixed. macOS shows its "bypass the private window picker" notice again for every new one,
  so a folder per version would bring it back with each update (#52563, #76488).
- It is reused while its code hash matches the installed helper and its signature is valid. Otherwise a
  new copy is verified beside it and moved into place, under a lock.
- A copy that is still running is moved to the first free `.previous-<n>.app`, not deleted. macOS checks a
  process against the files at its path, so without them the running helper would lose its permissions.
  The next replacement removes those that are no longer in use.
- There is no copy if the data folder is below a folder named `*.app`: it would count as inside an app too.
- Without a usable copy the helper runs inside Orca.app. A failure to make or start it is in the system log:
  `/usr/bin/log show --last 1h --predicate 'subsystem == "com.stablyai.orca.computer-use"'`.

## New grants need a new process

A process running as itself keeps getting its first Screen Recording denial, even after the user grants
the permission. So a refused screenshot asks from a new process, at most every 10 s. If that one has both
permissions, the agent ends its session after the reply, and the next command starts a new agent.

Keep such checks rare: a loop of helper launches and permission reads once made the mouse unusable
(#34390). The 5 s cap in `macos-computer-use-permission-status-gate.ts` covers only Orca's own status
reads, not this check or the one when an agent starts.

## Checking a change

- `pnpm dev` shows only the restart after a new grant, never the copy: its helper isn't inside an app, and
  `--self-responsible` skips the choice.
- Grants given to a released Orca don't apply to a build you signed yourself. To test with real ones, build
  the helper with its own `ORCA_COMPUTER_MACOS_BUNDLE_ID`, grant them to that app, and remove them afterwards
  with `tccutil reset All <that ID>`. An ad hoc signed build needs them again after every rebuild.
- The log shows which app macOS judged (`Sub:{…}`, macOS 27), with or without grants:
  `/usr/bin/log show --last 5m --info --debug --predicate 'process == "tccd" AND eventMessage CONTAINS "Handling access request"'`.
