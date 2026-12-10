# Coordinator loop

## Task DAGs

A Task needs a Run, so create one first. Workers editing the same files at once
need separate workspaces.

```text
ORCA orchestration run-create --environment local --objective "<goal>"
ORCA orchestration task-create --environment local --spec "<dependent work>" --deps <json_array>
ORCA orchestration task-list --environment local --ready --brief
ORCA orchestration worker-start --environment local --task <task_id> --worktree current --agent <agent>
```

On every wake, start the Tasks `task-list --ready` shows.

## Outside Orca

Orca gives a session it manages `ORCA_TERMINAL_HANDLE` or
`ORCA_AGENT_SESSION_ID`. When neither is set, Orca has no coordinator mailbox
for this session and no place to type a wake into. Orca may infer the one
terminal in the working directory; an explicit handle avoids that guess. A
live Orca terminal handle can stand in when the user names the terminal that
should own the Run; pass it with `--from` to the mutations and `--terminal` to
`check`. Do not borrow an unrelated sibling's handle.

```text
ORCA orchestration run-create --environment local --from <handle> --objective "<goal>"
ORCA orchestration worker-start --environment local --from <handle> --run <run_id> --spec "<task>" --worktree current --agent <agent>
ORCA orchestration check --environment local --terminal <handle> --run <run_id> --wait --types "worker_done,escalation,question" --json
```

When inference also fails (no terminal or several), `run-create`,
`worker-start` and `check` fail with `no_active_sender_terminal`; there is no
wake path. Use a one-way handoff (`ORCA worktree create --prompt` or
`ORCA agent launch --prompt`) and end your turn instead.

Run the check once as a blocking command. It returns the next batch that
includes a `worker_done`, `escalation` or `question`, which is your wake. Act on
that batch, then run the same check again while any worker is still live. If
`--timeout-ms` expires while workers are still live, run it again too. Do not
wrap plain `check` in a polling loop: every consuming check marks its batch
handled.

## Several Runs

A later `run-create` keeps your earlier Runs: their mail still wakes you, but
commands without `--run` use the newest Run, so pass `--run <id>` for an earlier
one. `run-use` keeps only the Run it names.
