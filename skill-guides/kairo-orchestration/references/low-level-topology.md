# Low-level topology

```text
KAIRO terminal create --worktree active --title <task_name> --command "<agent_command>" --json
KAIRO terminal wait --terminal <handle> --for tui-idle --timeout-ms 60000 --json
KAIRO orchestration dispatch --task <task_id> --to <handle> --inject
```

To give a Task to a terminal or chat Kairo did not start:

```text
KAIRO orchestration worker-start --task <task_id> --terminal <handle> --json
```
