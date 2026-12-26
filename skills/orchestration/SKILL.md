---
name: orchestration
description: >-
  Load automatically only in an Orca-managed session. Check the agent's own launch
  for TERM_PROGRAM=Orca and ORCA_TERMINAL_HANDLE in a terminal,
  ORCA_AGENT_TEAMS_LEADER_PANE in a team pane, or ORCA_STRUCTURED_SESSION=1
  in a structured chat. A worker's prompt carries Task and Dispatch IDs. If context is
  unknown or standalone, load only when the user invokes this skill directly or
  explicitly asks for Orca orchestration, workers, or supervision. Inside Orca,
  use workers for supervised work (monitoring, task DAGs, ask/reply,
  decision gates), parallel changes across agents, worktrees or branches, and
  work needing another provider or its own Orca workspace, such as
  "have Codex review this and report back" from Claude. Keep searches, reads,
  and research in your workspace with your own subagents unless the user asks
  for an Orca worker or, in an Orca-managed session, names another agent provider.
  For Orca workflows, use `orca-cli` for one-way handoffs, shell commands,
  worktree management, and terminal control.
---

# Orca Orchestration

This discovery stub loads the version-matched guide from the Orca executable used for this session.

For implicit use, confirm the current session runs in Orca before resolving the CLI.
An ordinary Orca terminal sets `TERM_PROGRAM=Orca` and a nonempty
`ORCA_TERMINAL_HANDLE`. Agent Teams removes `TERM_PROGRAM` and sets
`ORCA_AGENT_TEAMS_LEADER_PANE` for both the leader and each teammate.
Use these signals only in the pane's own launch environment. Values copied
from another terminal do not establish where this agent runs.
If their origin is unclear, check which terminal host owns the agent's interactive
shell. If you cannot establish that, treat the terminal context as unknown.
A structured chat can have `ORCA_STRUCTURED_SESSION` instead, and a dispatched
worker can use the Task and Dispatch IDs in its launch prompt.
If the session context is unknown or standalone, continue with the current agent's
tools unless the user invokes this skill directly or explicitly asks for Orca
orchestration, workers, or supervision.

Never substitute a non-Orca subagent tool when the user asked for Orca orchestration.

## Resolve the CLI for this session

Choose the executable once and reuse it for every later command:

- If the `ORCA_CLI_COMMAND` environment variable is set, use its value. Orca exports it
  in sessions it starts when it knows their executable, such as WSL terminals and agent
  chats.
- Otherwise, in a dev checkout whose session exposes `ORCA_DEV_REPO_ROOT`, use `orca-dev`.
- Otherwise, on Linux outside an Orca-managed terminal, use `orca-ide`. Never run bare
  `orca` there — outside Orca's terminals it normally resolves to the
  GNOME Orca screen reader (`/usr/bin/orca`) and starts speech on the user's machine.
- Otherwise, use `orca`.

Below, `ORCA` is a placeholder for the executable you resolved. Substitute it before
running anything; do not create a shell variable or run `ORCA` literally. This works the
same way in POSIX shells, PowerShell, and cmd.exe.

If the selected executable cannot run, report its exact error and stop. Do not fall through
to another executable, which could silently target a different Orca build. Exception: when
`ORCA_CLI_COMMAND` or `ORCA_TERMINAL_HANDLE` is set (Orca supplied the executable), a
sandboxed shell that reports it as not found (`No such file or directory`, exit 127), not
recognized or access denied before Orca itself runs cannot read Orca's install. Re-run that
command, and later Orca commands, with escalated permissions before giving up.

## Load the version-matched guide before running Orca commands

```text
ORCA skills get orchestration
```

That prints the compact, version-matched guide for the exact binary that will handle your
next commands. It covers the normal local coordinator loop and dispatched-worker
obligations. For a conditional action gate such as remote placement, uncertain release
recovery, or expanded DAG work, load only the reference that gate names with
`ORCA skills get orchestration --reference references/<file>.md`
(`--references` lists the names). If that binary rejects `--reference`, run
`ORCA skills get orchestration --full` and read the named bundled reference before acting.

Use the selected executable's `--help` for commands or flags the guide does not cover. A
`runtime_unavailable` error is usually transient while Orca is busy or restarting: wait a few
seconds and retry the command. Before retrying a command that changes something, check whether
it already took effect, and reuse any request ID the error names. `ORCA open` can bring Orca's
window to the front over the user's work, so never run it to retry a failed command. Run it only
when the user asks, or when Orca is really not running: `ORCA status --json` reports
`result.app.running: false` and no `result.app.restarting`, or every command, `ORCA status` included, still cannot connect
after about 30 seconds of retries. If a command fails with `runtime_access_denied`, your
sandbox blocked the connection: re-run it with escalated permissions, and do not run
`ORCA open` or restart Orca. If `skills get` is unknown,
explain that updating Orca restores the guide; use `--help` for read-only discovery and do not
guess unsupported commands.
