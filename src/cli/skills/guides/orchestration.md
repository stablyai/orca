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

Use the executable that served this guide wherever you see `ORCA`. Fetch this
guide once. Open only the references you need with
`ORCA skills get orchestration --reference <name>`. These are CLI selectors,
not files. List them with `ORCA skills get orchestration --references`.

If your prompt has Task and Dispatch IDs, follow your worker preamble. Use
`ask` for questions, then end your turn. Orca wakes you with the answer.
Quote configured settings or say unknown. Never infer effort from numeric
`reasoning_effort`. For a handoff with nothing back, use
`orca-cli` and end your turn.

## Start work

```text
ORCA orchestration worker-start --environment local --spec "<task>" --worktree current --agent <agent>
```

- Specify the deliverable, scope, constraints, allowed edits and evidence.
  In cmd.exe use `--spec "Review this change"` or `--spec-file <path>` for complex text.
  Send fixes to your worker unless the user gave them to you.
- Use the agent the user named, otherwise your own on the same execution
  host. For a different host ask if unspecified. A missing CLI can time out
  at `agent_readiness`. Add `--model` only if requested. Use `ORCA agent models`
  to find its agent if needed.
- Use `--environment local` here, including on `run-create`, `task-create`,
  `task-list` and `worker-list`, even if the shell points elsewhere.
  For a paired start use `--on <server>` instead. Before choosing a machine
  for another project, a named machine (even earlier in this Run), SSH,
  WSL or no current project, read `placement-and-remote` ("Which machine").
  Include its Placement line in the spec when the user named a machine
  (even "here") or "Which machine" picked one.
- Use `current` to share. For a named or existing workspace in progress
  or one specified by `SOUL.md`, use `--worktree <selector>` without `--repo`.
  Never touch unrelated workspaces. Continue your own worker on the same
  work with `send`, even if closed. Use fresh workers for unrelated work,
  independent reviews, explicit fresh starts and parallel work.
- Only create Git worktrees when asked, to avoid conflicts, or for fresh
  unrelated bot code work. Let `worker-start` create them. Never make
  checkouts yourself. Use `--worktree new-child --name <short-name>` under
  yours (add `--repo <git-repo>` from a bot or multi-repo folder), or
  `--worktree new-top-level --repo id:<repoId> --name <short-name>` without
  a parent. Find IDs with `ORCA repo list --json`. Folder projects use
  `current` or an existing workspace. See `placement-and-remote` for details.
- For independent workers read `parallel-start` and launch up to four at
  once in one shell command. Start the rest as slots free up. For Task DAGs
  or multiple Runs read `coordinator-loop`. For custom argv or terminal
  layouts read `low-level-topology`.
- Follow the receipt's `next`. Then **end your turn**, even when asked to
  report back. Never poll or run watch scripts. A plain `check` can consume
  mail and prevent a wake.

## Shell and retry safety

Single-quote `--spec`, `--body`, `--subject`, `--question` and `--note` to keep backticks and `$()` literal. In fish, double literal backslashes first. Write an apostrophe as `'\''` in Bash, zsh or fish. In PowerShell double each apostrophe, including curly ones (`'I''m ready'` or `'I’’m ready'`). In cmd.exe use double quotes for simple values, as in `--subject "Blocked" --body "Need access"`, `--question "Which host?"` or `--note "In progress"`. For embedded quotes or trailing backslashes in Windows PowerShell 5.1 or cmd.exe, or `%` or `!` in cmd.exe, put the text in a file and pass `--body-file <path>` or `--note-file <path>`. Keep subjects and questions simple.
Write multiline text to a file with your file tool, then pass that file: --body-file, --spec-file, git commit -F, gh ... --body-file.
Never use heredocs (<<) or here-strings (<<<). They can hang the shell.
If send, reply or worker-start fails, do only what the CLI prints and keep that file unchanged. Never retry on your own or with a new ID.

If `worker-start` returns `failedStage`, never rerun it. Read
`recovery-and-cleanup`. For any other failure follow only the CLI's directions.

## Communicate

```text
ORCA orchestration send --to dispatch:<dispatch_id> --subject '<clear task title>' --body '<message>'
ORCA orchestration worker-read --dispatch <dispatch_id>
```

Never steer or read a worker through its terminal. Mail can steer a busy
worker or queue until turn end. To follow up with your finished worker in
this Run, use `send --to dispatch:<dispatch_id>` as above with the default
`status` type. Omit `--on` and never use `--type question` for this.
For item or remote cases, interrupts, bot or group mail, read
`messaging-and-gates` first. Bot status never wakes.
Use `reply` to answer a waiting bot and `question` or `handoff` to request action.
Each reply wakes the asker.

## When Orca wakes you

- Act on chat messages directly. Run `check` only when a wake names the
  command. Handle the whole batch before checking again.
- Answer a question from the task or user instructions with
  `ORCA orchestration reply --id <message_id> --body '<answer>'`.
  Otherwise ask the user first and keep the asking worker waiting with
  `ORCA orchestration send --to dispatch:<dispatch_id> --thread-id <message_id> --subject 'Asking the user' --body '<what you asked>'`.
- An `escalation` with `stopReason` means no `worker_done`. Read
  `recovery-and-cleanup` for escalations and before any retry, stop, reset,
  cancellation or abandonment. For `lost` inspect `worker-show` first.
  Requesting a stop or fencing a task does not prove the agent stopped.
  Silence and timeouts never prove exit or authorize recovery.
  If liveness is `unverifiable`, report the uncertainty without sending mail or retrying.
  If `closedBy: user`, never restart unless asked.
- `worker_done` settles the Task. Never mark a reported failure completed.
  A failing check is a successful investigation if it delivers the requested
  result. Success unblocks dependents even with bad findings. Start work
  requiring good results manually after reviewing the report.
- When all settle, report each outcome, evidence and blockers. Rerun checks
  only for gaps or contradictions. Workers normally close automatically.
  Add `--keep-open` at launch if the user wants to keep using the chat.
  See `worker-teardown` for keeping a running worker or checking liveness.
- To recover context use `ORCA orchestration inbox --terminal run:<run_id> --limit 50`
  for handled mail or add `--pending-questions` for unanswered questions.
  Use `ORCA orchestration dispatch-show --environment local --task <task_id>`
  for the latest Dispatch and `ORCA orchestration task-list --environment local --run <run_id>`
  for all Tasks, including undispatched ones.
