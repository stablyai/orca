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

## Coordinating from outside Orca

A process with no Orca terminal or chat, such as a systemd unit, cron job or script, names itself with `--from automation:<id>` on `run-create`, `worker-start`, `task-create` and `send`, and with `--terminal automation:<id>` on `check`. `<id>` is 1-64 letters, digits, `.`, `_` or `-`, starting with a letter, and Orca refuses an id containing a token it would mask as a Dispatch capability (a word starting `dcap_` with 20 or more letters, digits, `_` or `-` after it). Each id is its own coordinator, fenced like any other.

Orca cannot wake it, so it waits for reports with `orchestration check --terminal automation:<id> --run <run-id> --wait`, naming the Run its receipt gave, since a check without `--run` reads its newest Run. It has no workspace, so `worker-start` needs `--worktree new-top-level --repo <selector>` or an explicit `--worktree <selector>`. Anything running inside Orca is refused `automation:` and acts as itself. Run one process per automation id at a time: two live processes with the same id share its Runs and take each other's reports, so start a replacement job only after the previous one has exited.
