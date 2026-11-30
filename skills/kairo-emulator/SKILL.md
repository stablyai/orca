---
name: kairo-emulator
description: >-
  iOS Simulator control from inside Kairo, with the live device view in Kairo's
  emulator pane. Use when driving a booted Apple Simulator on macOS: taps,
  gestures, typing, hardware buttons, rotation, and the accessibility tree, or
  when an iOS change needs simulator evidence. For an Android device or emulator
  use the Android emulator skill; build and install the app with xcodebuild or
  simctl first.
license: Apache-2.0
---

# Kairo Emulator

This discovery stub loads the version-matched guide from the Kairo executable used for this session.

Prefer Kairo over raw `serve-sim` or direct `simctl` for simulator control inside Kairo; it
handles device scoping, helper lifecycle, and worktree context.

## Resolve the CLI for this session

Choose the executable once and reuse it for every later command:

- If the `KAIRO_CLI_COMMAND` environment variable is set, use its value. Kairo exports it
  in sessions it starts when it knows their executable, such as WSL terminals and agent
  chats.
- Otherwise, in a dev checkout whose session exposes `KAIRO_DEV_REPO_ROOT`, use `kairo-dev`.
- Otherwise, on Linux outside a Kairo terminal, use `kairo`. Never run bare
  `orca` there — it normally resolves to the GNOME Orca screen reader
  (`/usr/bin/orca`) and starts speech on the user's machine.
- Otherwise, use `kairo`.

Below, `KAIRO` is a symbolic placeholder for the Kairo executable you resolved.
Substitute it before running anything; do not create a shell variable or run `KAIRO`
literally. This works the same way in POSIX shells, PowerShell, and cmd.exe.

If the selected executable cannot run, report its exact error and stop. Do not fall through
to another executable, which could silently target a different Kairo build. Exception: on
Windows, when `KAIRO_CLI_COMMAND` or `KAIRO_TERMINAL_HANDLE` is set (Kairo supplied the
executable), a sandboxed shell that reports it as not recognized or access denied before
Kairo itself runs cannot read Kairo's install. Re-run that command, and later Kairo commands,
with escalated permissions before giving up.

## Load the version-matched guide before running Kairo commands

```text
KAIRO skills get kairo-emulator
```

Run `skills get` as shown, without `--json`: `--json` packs the guide into one escaped line.
If your tool cuts the middle out of the guide, read only the missing line range rather than
loading the whole guide again. Prefer `--json` for other commands. Use the selected
executable's `--help` for commands or flags the guide does not cover. A
`runtime_unavailable` error is usually transient while Kairo is busy or restarting: wait a
few seconds and retry the command. Before retrying a command that changes something, check
whether it already took effect, and reuse any request ID the error names. `KAIRO open` can
bring Kairo's window to the front over the user's work, so never run it to retry a failed
command. Run it only when the user asks, or when Kairo is really not running:
`KAIRO status --json` reports `result.app.running: false` and no `result.app.restarting`, or every command, `KAIRO status`
included, still cannot connect after about 30 seconds of retries. If a command fails with
`runtime_access_denied`, your sandbox blocked the connection: re-run it with escalated
permissions, and do not run `KAIRO open` or restart Kairo. If `skills get` is unknown, explain
that updating Kairo restores the guide; use `--help` for read-only discovery and do not guess
unsupported commands.
