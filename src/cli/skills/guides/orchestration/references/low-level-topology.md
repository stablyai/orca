# Low-level topology

```text
TOPO terminal create --worktree active --title <task_name> --command "<agent_command>" --json
TOPO terminal wait --terminal <handle> --for tui-idle --timeout-ms 60000 --json
TOPO orchestration dispatch --task <task_id> --to <handle> --inject
```

To give a Task to a terminal or chat Topo did not start:

```text
TOPO orchestration worker-start --task <task_id> --terminal <handle> --json
```

In a busy chat, a new Task assigned with `dispatch --inject` or
`worker-start --terminal` waits as a card until the current turn ends.
To steer that turn where the provider supports it, use
`TOPO orchestration send --to dispatch:<dispatch_id> --subject '<topic>' --body '<message>'`. In cmd.exe use plain words with double quotes, as in `--subject "Update" --body "Please check again"`.
