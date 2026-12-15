<!-- Single-authored blocks shared by every skill stub. -->

<!-- block: resolver -->

## Resolve the CLI for this session

Choose the executable once and reuse it for every later command:

- If the `TOPO_CLI_COMMAND` environment variable is set, use its value. Topo exports it
  in sessions it starts when it knows their executable, such as WSL terminals and agent
  chats.
- Otherwise, in a dev checkout whose session exposes `TOPO_DEV_REPO_ROOT`, use `topo-dev`.
- Otherwise, on Linux outside a Topo-managed terminal, use `topo-ide`. Never run bare
  `topo` there — outside Topo's terminals is not on `PATH`.
- Otherwise, use `topo`.

Below, `TOPO` is a placeholder for the executable you resolved. Substitute it before
running anything; do not create a shell variable or run `TOPO` literally. This works the
same way in POSIX shells, PowerShell, and cmd.exe.

If the selected executable cannot run, report its exact error and stop. Do not fall through
to another executable, which could silently target a different Topo build. Exception: on
Windows, when `TOPO_CLI_COMMAND` or `TOPO_TERMINAL_HANDLE` is set (Topo supplied the
executable), a sandboxed shell that reports it as not recognized or access denied before
Topo itself runs cannot read Topo's install. Re-run that command, and later Topo commands,
with escalated permissions before giving up.

<!-- block: no-guessing -->

Run `skills get` as shown, without `--json`: `--json` packs the guide into one escaped line.
If your tool cuts the middle out of the guide, read only the missing line range rather than
loading the whole guide again. Prefer `--json` for other commands. Use the selected
executable's `--help` for commands or flags the guide does not cover. A
`runtime_unavailable` error is usually transient while Topo is busy or restarting: wait a
few seconds and retry the command. Before retrying a command that changes something, check
whether it already took effect, and reuse any request ID the error names. `TOPO open` can
bring Topo's window to the front over the user's work, so never run it to retry a failed
command. Run it only when the user asks, or when Topo is really not running:
`TOPO status --json` reports `result.app.running: false` and no `result.app.restarting`, or every command, `TOPO status`
included, still cannot connect after about 30 seconds of retries. If a command fails with
`runtime_access_denied`, your sandbox blocked the connection: re-run it with escalated
permissions, and do not run `TOPO open` or restart Topo. If `skills get` is unknown, explain
that updating Topo restores the guide; use `--help` for read-only discovery and do not guess
unsupported commands.
