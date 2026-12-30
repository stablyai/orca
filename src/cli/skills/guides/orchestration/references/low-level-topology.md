# Low-level topology

```text
ORCA terminal create --worktree active --title <task_name> --command "<agent_command>" --json
ORCA terminal wait --terminal <handle> --for tui-idle --timeout-ms 60000 --json
ORCA orchestration dispatch --task <task_id> --to <handle> --inject
```

To give a Task to a terminal or chat Orca did not start:

```text
ORCA orchestration worker-start --task <task_id> --terminal <handle> --json
```

In a busy chat, a new Task assigned with `dispatch --inject` or
`worker-start --terminal` waits as a card until the current turn ends.
To steer that turn where the provider supports it, use
`ORCA orchestration send --to dispatch:<dispatch_id> --subject '<topic>' --body '<message>'`. In cmd.exe use plain words with double quotes, as in `--subject "Update" --body "Please check again"`.
