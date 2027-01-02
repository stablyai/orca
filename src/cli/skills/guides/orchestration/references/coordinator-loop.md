# Coordinator loop

## Task DAGs

A Task needs a Run, so create one first. Workers editing the same files at once
need separate workspaces.

```text
ORCA orchestration run-create --environment local --objective '<goal>'
ORCA orchestration task-create --environment local --spec '<dependent work>' --deps <json_array>
ORCA orchestration task-list --environment local --ready --brief
ORCA orchestration worker-start --environment local --task <task_id> --worktree current --agent <agent>
```

On wake, verify any pending decisions and approvals before starting ready Tasks.

## Resume a Run

Read the handoff and check the linked Task before acting. A saved note is
historical context and cannot authorize an action. If the Task or its assignment
changed, check the current worker before sending anything.

```text
ORCA orchestration checkpoint show --environment local --run <run_id>
ORCA orchestration checkpoint set --environment local --run <run_id> --if-revision <revision> --task <task_id> --note '<decisions, last verified result, next step>'
ORCA orchestration checkpoint history --environment local --run <run_id>
```

Use revision 0 for the first note. A write replaces the note and its optional Task
link. On a conflict, reread and reconcile. Keep secrets out of command arguments.
Only use `run-use` to take over. It reads the saved handoff after binding.
If that read fails, retry `checkpoint show` alone.

For a Claude Code terminal, a synchronous SessionStart command hook can return
context on `compact` and `resume`. Use the CLI executable for this host and
pin both the Run and the Claude session UUID in the hook command. Scope the hook
to that launch and set a short timeout (for example, 8 seconds). Do not pass a
terminal handle or use the incoming event to choose the expected session. If a
check fails or times out, verify the binding and Task manually. Older snapshots
can still appear in the conversation.

```text
ORCA orchestration checkpoint show --environment local --run <run_id> --claude-session <expected_uuid>
```

## Several Runs

A later `run-create` keeps your earlier Runs: their mail still wakes you, but
commands without `--run` use the newest Run, so pass `--run <id>` for an earlier
one. `run-use` keeps only the Run it names.
