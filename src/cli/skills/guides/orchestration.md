---
name: orchestration
description: >-
  Run work in separate Orca worker agents and get their results back. Use when
  the user invokes /orchestration, asks for Orca workers or supervision
  (monitor, task DAGs, ask/reply, decision gates), or asks to split,
  parallelize or fan out code changes across agents, worktrees or branches;
  use Orca workers for those. Also use when the work needs a different agent
  (such as Codex from Claude) or its own Orca workspace: "Have Codex (or
  Claude) review this and report back" means an Orca worker of that agent.
  Also use when you are a dispatched worker (a prompt with Task and Dispatch
  IDs: ask, worker_done). Unless the user asks for Orca workers or a named
  agent, searches, reads and research in your workspace stay with your own
  subagents, even in parallel. Use `orca-cli` to hand work off
  with nothing expected back ("hand off", "handover", "give this to another
  agent", "another worktree"), and for terminal control, shell commands,
  worktree management, and reading or waiting on terminals.
---

# Orca orchestration

If your prompt has a preamble with Task and Dispatch IDs, you are a worker:
follow the preamble. To ask your coordinator, run `ask`, then end your turn;
Orca wakes you with the answer. To hand work off with nothing back, use `orca-cli`.
If asked, quote the settings line or report unknown. Never infer effort from numeric `reasoning_effort`.

## Recipe

`ORCA` stands for the executable you used to run `skills get`; type it in its
place and use it for every command.

Open a bundled reference with `ORCA skills get orchestration --reference <name>`.
Reference names are CLI selectors, not installed files.

Single-quote `--body`, `--subject`, `--question` and `--note` to keep backticks and `$()` literal. In fish, double literal backslashes first. Write an apostrophe as `'\''` in Bash, zsh or fish. In PowerShell double each apostrophe, including curly ones (`'I''m ready'` or `'I’’m ready'`). In cmd.exe use double quotes for simple values, as in `--subject "Blocked" --body "Need access"`, `--question "Which host?"` or `--note "In progress"`. For embedded quotes or trailing backslashes in Windows PowerShell 5.1 or cmd.exe, or `%` or `!` in cmd.exe, put the text in a file and pass `--body-file <path>` or `--note-file <path>`. Keep subjects and questions simple.
Write multiline text to a file with your file tool, then pass that file: --body-file, --spec-file, git commit -F, gh ... --body-file.
Never use heredocs (<<) or here-strings (<<<); they can hang the shell.
If send, reply or worker-start fails, do only what the CLI prints and keep that file unchanged. Never retry on your own or with a new ID.

```text
ORCA orchestration worker-start --environment local --spec "<task>" --worktree current --agent <agent>
```

`--environment local` keeps a command on this machine's Orca whatever
`ORCA_ENVIRONMENT` or a pairing code in your shell selects. Put it on every
start you mean to run here, and on the commands that create or list that
Run's Tasks and workers (`run-create`, `task-create`, `task-list`,
`worker-list`) so they reach the same Orca; a start on a paired server takes
`--on <server>` instead.

For one Task's latest Dispatch, run
`ORCA orchestration dispatch-show --environment local --task <task_id>`; for
every Task's ID and status in a Run, including undispatched ones, run
`ORCA orchestration task-list --environment local --run <run_id>`.

`<agent>` is an Orca agent id: one the user named, else the agent you are
running as when the worker shares your execution host. Otherwise, such as a
different SSH/WSL host or `--on`, ask the user. `worker-start` does not check
that the CLI is installed; a missing one fails as an `agent_readiness` timeout.

- Start independent workers at the same time, up to about 4 at once, and
  start the rest as those return. Separate tool calls often run one after
  another, so start each group from one shell command: load
  the `parallel-start` reference for the POSIX and PowerShell forms.
  Then **end your turn**. "Report back" and
  "tell me when it's done" still mean end your turn; Orca wakes you and you
  report then.
- If a receipt has `next`, follow it. When Orca has nothing for you, end your
  turn.
- `--worktree current` uses your workspace (folder projects stay in `current` or
  an existing workspace selector; `new-child` and `new-top-level` create Git
  worktrees only). For another existing workspace—when the user names or passes
  one, when work is expected to continue on an existing workspace already in
  progress (such as a branch, PR or lane from `ORCA worktree ps` with no worker
  of yours to continue), or when `SOUL.md` says to—pass `--worktree <selector>`
  and omit `--repo` (add `--on <server>` on a paired server); continue a worker
  you started on that work—live, finished, or closed—with `send` rather than
  starting a second one, and never touch unrelated active workspaces. Use a new
  Git worktree only when the user
  asks or sharing would conflict (or by default for fresh, unrelated Git code
  work from a bot): `--worktree new-child --name <short-name>` nests it under
  yours (bots and multi-repo folder workspaces add `--repo <git-repo>`). For
  one with no parent, use
  `--worktree new-top-level --repo id:<repoId> --name <short-name>`
  (`ORCA repo list --json` gives the id). If nothing needs to come back to you
  (the user will work in those chats), don't start workers; per workspace run
  `ORCA worktree create --name <name> --no-parent --agent <agent> --prompt "<brief>" --json`
  and end your turn.
- Pick the machine before you start when the user named another machine for
  this project, now or earlier in this Run, when the work is for another
  project, or when your workspace has no project: load
  the `placement-and-remote` reference ("Which machine"). Otherwise your
  current workspace's project runs where you are, with no host check.
- Add `--model` only if the user named one. If it is not one of your agent's models, run `ORCA agent models` to find the installed agent that has it, and use that agent.
- If `worker-start` fails with a `failedStage`, do not rerun it; open the
  `recovery-and-cleanup` reference. Without a `failedStage` (such as
  `runtime_unavailable`), do only what the CLI prints, including a rerun it
  asks for.
- To talk to a worker, use
  `ORCA orchestration send --to dispatch:<dispatch_id> --subject '<clear task title>' --body '<message>'`
  in any state. If the provider accepts input mid-turn, mail can steer a busy
  chat without stopping it. Otherwise mail waits for the turn to end.
  A finished or closed worker you started in this Run can take direct follow-up
  work too—locally or on a paired server advertising
  `orchestration.remote-owned-workers.v1`—instead of starting a second worker
  with `worker-start`: Orca continues it in place or reopens its saved
  conversation/thread as a follow-up Task that reports with `worker_done` (do
  not pass `--on` for a Dispatch follow-up). Use the default `--type status`
  (or `dispatch`/`handoff`), not `--type question` (which refuses finished
  workers); the `--subject` becomes the follow-up task title, and the receipt
  reports `follow_up`, `reopened`, or `started_fresh`. Find a finished worker's
  `dispatch:<dispatch_id>` from `ORCA orchestration worker-list`, its Item link,
  or a bot's `ORCA bot work list`; if its Item is closed or no longer listed,
  check `ORCA bot item list --all` then `ORCA bot item show <n>` (do not scan
  unrelated Items). Only the chat coordinating that Run can send follow-ups to
  its finished worker; if `send` refuses with `consumer_fenced` (started from
  another chat) or if a legacy paired-server attachment refuses with
  `dispatch_inactive`, start a new worker in its workspace with
  `worker-start --worktree <selector>` (adding `--on <server>` on a paired
  server; open the `placement-and-remote` reference first). In the same chat,
  `send` without `--item` continues a finished worker even when it belonged to
  an earlier Item; pass `--item <n>` only for a local finished worker that has
  no Item or already belongs to open Item `<n>` (never pass `--item` to a
  paired-server worker, and do not rebind a worker to a different Item—omit
  `--item`, or reopen its completed Item with
  `ORCA bot item set <n> --status in-progress`, asking first if your owner
  canceled it). Only a worker you started counts; unrelated work, an
  independent/blind review, an explicit fresh start, and parallel work each get
  a new worker (the same folder alone is not a continuation).
  Add `--interrupt` to stop a running worker's current turn and make the message
  the next input. Check the receipt; if the worker couldn't be interrupted, it
  gets normal mail.
- Bots: status never wakes. A bot's `--type status` to another bot or to its
  own other chat goes on an item, and the other bot reads it there. To answer a
  bot waiting on you, use `ORCA orchestration reply --id <message_id>`; to make
  one act, send `--type question` or `--type handoff` (its reply comes back to
  the sending chat by mail, not rendered in the receiving chat's transcript).
  While that bot waits on your answer to its question or handoff (24 hours, or
  until its item closes), a status to it is refused: reply to it instead. A
  reply can follow an earlier acceptance, and each reply wakes the asker.
  To move a topic one-way to another chat of the **same bot** so that sibling
  chat continues visibly with the person for that chat (the owner or that
  chat's teammate) with no reply loop, send
  `ORCA orchestration send --to bot:<your name> --chat <id|new> --type handover [--item <n>] --subject '<topic>' --body '<brief>'`
  (or `--to orca_session_id:<id>` using the bare ID after stripping the
  `chat:` prefix printed by `ORCA bot chats`). Add `--item <n>` to transfer
  open item ownership once the target chat confirms accepting the turn. If
  `queued` or `pending`, ownership stays unchanged, the receipt reports
  `itemNotTransferred`, and Orca does not automatically retry the transfer:
  confirm this handover (matching its subject) ran via
  `ORCA agent read <targetSessionId>` and check `ORCA bot item show <n>` before
  reassigning separately, or leave ownership unchanged until the receiving chat
  or an authorized operator confirms receipt; never resend. If delivery succeeded with `itemTransferUncertain`, check
  `ORCA bot item show <n>` (or retry with the same `--retry-request` ID once
  available) without resending or blindly reassigning.

Never:

- Poll or run watch scripts: a script's plain `check` takes your mail, so it is
  hidden from you and Orca has nothing to wake you with. Orca wakes you.
- Steer or read through a worker's terminal: a worker may be a chat with none.
  Use `send` to steer and
  `ORCA orchestration worker-read --dispatch <dispatch_id>` to read its recent
  output; both work for every worker.
- Make checkouts yourself; let `worker-start` create a worker's workspace.

## When Orca wakes you

- In a chat, each message arrives whole as its own message: act on it. A wake
  that names a `check` command (a terminal, or one message too large for a chat
  message) means run that command. Answer a `question` with
  `ORCA orchestration reply --id <message_id> --body '<answer>'` when the answer
  follows from the task or the user's instructions; otherwise ask the user first.
  While you ask the user, keep the worker (the question's `from`) waiting with
  `ORCA orchestration send --to dispatch:<dispatch_id> --thread-id <message_id> --subject 'Asking the user' --body '<what you asked>'`.
- An `escalation` with `stopReason` means the worker stopped without
  `worker_done`: for `lost`, inspect `worker-show` first — the original agent
  may still be running, and `unverifiable` liveness does not authorize sending
  mail or retrying (report the uncertainty instead); for `exited`, process exit
  is confirmed — stop if needed, then retry it or tell the user; for other stop
  reasons, steer it with `send`, stop and retry it, or tell the user. With
  `closedBy: user`, do not start it again unless the user asks.
- A `worker_done` settles its Task; never mark a reported failure completed.
- When every worker has settled, report to the user per Task: outcome,
  evidence, open blockers.
- Lost track? `ORCA orchestration inbox --terminal run:<run_id> --limit 50`
  shows mail `check` already handled; add `--pending-questions` for worker
  questions no one has answered.

Finished workers close on their own unless `worker-list` gives one a `next`; follow
it. Kept-open workers, including new-workspace ones, stay open for the user.
A closing worker also closes the setup terminal and startup tabs its start opened,
and terminals it created without `--keep-open` (workers started before this version,
or on a legacy paired host, have none); a failed setup stays open.
`send` reopens a closed worker when you need it again.
Start a worker in your workspace with `--keep-open` when the user will keep using
its chat after it reports: they want to watch it or talk to it. To keep one already
started, run
`ORCA orchestration worker-keep-open --dispatch <dispatch_id>`.

## Task spec

Make each spec self-contained: the target, the change, constraints, what the
worker may edit, and the evidence that proves it is done. Say what the
deliverable is. A failing command or check the worker runs is a result to
report (succeeded), not a failed Task, unless it keeps the worker from
finishing. A Task that succeeds unblocks its dependents even when its report
lists problems; if a later Task should start only on good results, start it
yourself after reading the report instead of making it depend on this one.
Send fixes to a worker unless the user gave them to you.

If the user said which machine to use, this one ("here") included, or "Which
machine" picked it, a new Task's spec ends with a second line, either a line
break inside the quotes or the last line of a `--spec-file`:

```text
--spec "<task>
Placement: <machine name> (<kind> <id>), <reason>."
```

This machine is `this machine (local)`; a reason is `the user named it`.

Fetch this guide once. Summarize the worker's evidence; rerun checks only for a
gap or contradiction.

## Safety

Silence, a timeout, or `unverifiable` liveness alone never proves exit or authorizes
autonomous recovery. For explicit user cancellation or assignment abandonment,
load the `recovery-and-cleanup` reference: requesting a guarded stop or fencing an
assignment does not prove its agent stopped.

## References

List names with `ORCA skills get orchestration --references`.

| Situation                                                                 | Reference name         |
| ------------------------------------------------------------------------- | ---------------------- |
| Task DAGs, several Runs                                                   | `coordinator-loop`     |
| Another project or machine, child worktrees, SSH, WSL, a connected server | `placement-and-remote` |
| Group messages                                                            | `messaging-and-gates`  |
| A failed or unknown worker; retry, stop, reset                            | `recovery-and-cleanup` |
| How a worker ends: settled, ended, destroyed                              | `worker-teardown`      |
| Several independent workers at once                                       | `parallel-start`       |
| Custom argv or terminal layout                                            | `low-level-topology`   |
