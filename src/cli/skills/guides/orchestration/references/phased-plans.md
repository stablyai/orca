# Run a plan one phase at a time

Use this when each phase needs a fresh worker in your current workspace and
a passing project check before the next phase can start. Choose the project's check
(for example, `npm test`) and reserve it for the coordinator.
A worker can report `succeeded` even when tests fail, so omit `--deps`.

Create one Run. Repeat `task-create` for each numbered phase, then start only
the first Task. Give each worker its part of the plan and tell it where to stop.

```text
ORCA orchestration run-create --environment local --objective "<plan>"
ORCA orchestration task-create --environment local --run <run_id> --task-title "Phase 0" --spec "<phase 0 work>"
ORCA orchestration worker-start --environment local --run <run_id> --task <task_id> --worktree current --agent <agent>
```

End your turn. When Orca wakes you, match `worker_done` to the active Dispatch.
If the worker failed or stopped, pause and follow `recovery-and-cleanup`.
After a successful report, run the check yourself in that workspace.

- **Exit 0.** Report the Run ID and a checkpoint the user can carry into a
  new chat, e.g. `Phase 0, <task_id>, <dispatch_id>, npm test exited 0`.
  Start the next numbered Task with `worker-start` and end your turn. After
  the last phase, report the results.
- **First failure.** Write the relevant output and a request to fix it to a
  file. Send it to the same worker as shown below. Follow the receipt,
  track the follow-up Dispatch for this phase and end your turn.
  Run the same check when the fix comes back.
- **Second failure.** Stop. Give the user the Run ID, last checkpoint,
  failing phase, command and relevant output so they can resume later.

```text
ORCA orchestration send --environment local --to dispatch:<dispatch_id> --subject "Fix phase 0" --body-file <failure_details>
```

## Resume in another chat

In the same workspace, inspect the Run before taking it over.

```text
ORCA orchestration task-list --environment local --run <run_id> --full
ORCA orchestration worker-list --environment local --run <run_id>
```

Match the numbered Tasks and any follow-ups to the checkpoint. Resume at the
first phase without a verified pass. If a Task is `completed` but the check
result is missing, verify the current work before dispatching anything.
Never duplicate a live worker or assume a silent one stopped.

Only for an intended takeover, use
`ORCA orchestration run-use --environment local --id <run_id>`. It moves
coordination from the previous chat and unbinds your other Runs.
