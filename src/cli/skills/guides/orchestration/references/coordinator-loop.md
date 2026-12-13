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

## Several Runs

A later `run-create` keeps your earlier Runs: their mail still wakes you, but
commands without `--run` use the newest Run, so pass `--run <id>` for an earlier
one. `run-use` keeps only the Run it names.

## Batch routine mailbox wakes

Use `--wake-every 4 --wake-deadline 60s` with `run-create` when an idle
coordinator should wait for several routine updates. The first pending update
starts the deadline; later arrivals do not renew it. Questions, escalations,
replies, failed worker reports, and high-priority mail can wake the coordinator
early. Without the flag, existing behavior is unchanged. Worker Dispatch
mailboxes and manual mailbox reads do not wait for a batch.
