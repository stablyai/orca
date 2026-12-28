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

## Shared Runs and schedulers

Create an opt-in shared Run when a dispatcher and a chat both need to start and
steer its workers. Each coordinator joins with `run-use`; joining keeps the other
coordinators and the mailbox generation intact. Ordinary Runs still have one
coordinator.

```text
ORCA orchestration run-create --environment local --objective "<goal>" --shared
ORCA orchestration run-use --environment local --id <run_id>
```

Reports go to the common Run inbox. `check --run <run_id>` consumes pending mail
once across all coordinators; `check --run <run_id> --all` reads the recent shared
history, including reports another coordinator already handled. Use the Task's
state or an external task store to reconcile work before starting another worker.

A cron or launchd process without an Orca terminal can declare a stable named
caller. This is a same-user automation identity, not the session of a bot's chat;
an agent's injected identity still prevents it from declaring another caller.
Run these on the computer that owns the Run. Workers can run on a paired server
with the usual `worker-start --on <server>` placement.

```text
ORCA orchestration run-use --environment local --id <run_id> --from bot:dispatcher
ORCA orchestration worker-start --environment local --run <run_id> --from bot:dispatcher --spec "<task>" --worktree id:<workspace_id> --agent <agent>
ORCA orchestration check --environment local --run <run_id> --terminal bot:dispatcher --all
```

Use an explicit workspace selector: a headless caller has no current workspace.
Different processes using the same `bot:<name>` share one caller identity.

### Granting a sender without sharing the Run

When a scheduler only needs to start and follow up workers, keep the Run yours
and grant it sender access instead of making it a coordinator:

```text
ORCA orchestration run-grant-sender --environment local --sender bot:dispatcher --run <run_id>
ORCA orchestration worker-start --environment local --run <run_id> --from bot:dispatcher --spec "<task>" --worktree id:<workspace_id> --agent <agent>
ORCA orchestration run-revoke-sender --environment local --sender bot:dispatcher --run <run_id>
```

The sender can start workers in the Run and follow up any of its finished
workers, including ones you started. It does not become a coordinator: `check`
and `run-current` do not hand it the Run, and worker reports still reach you.
The grant is not a read boundary; a same-user caller can still list Run mail
with `orchestration inbox`. The grant lapses when you stop coordinating the
Run; `run-show` lists each sender and whether its grant still holds.
