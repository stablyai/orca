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

## Example: retry a failed export check before merging

Suppose a worker changes a CSV exporter. Require two fixtures: a comma in a
field must round-trip, and an empty input must produce just the header. Ask
for the commit ID and test output. Keep the merge under coordinator control:
a completed Task can unblock dependents, so do not queue a merge as an
ordinary dependent of the implementation Task.

1. Run both fixtures against the reported commit in an isolated checkout.
   If the header is missing, send the failing input and expected output back
   for a fix. Keep the candidate and record which commit failed. Do not
   merge or mark a completed Task failed just to retry it. If the worker has
   exited, create a follow-up Task with the failing case and candidate ID.
2. If the correct empty-file behavior needs an owner decision, create a gate
   on the pending follow-up before dispatch. Record the owner's actual answer:

   ```text
   ORCA orchestration gate-create --task <follow_up_id> --question "Should empty exports include the header?"
   ORCA orchestration gate-list --task <follow_up_id>
   ORCA orchestration gate-resolve --id <gate_id> --resolution "Include the header"
   ```

3. After an interruption, list gates and check the Task and worker state
   before sending another request. A resolved gate answers the question.
   It does not prove the fix passed.
4. Re-run both fixtures on the corrected change combined with the current
   target branch. Review the diff for unrelated edits. Merge only the
   verified result with permission. If either tip moves, verify again.

## Several Runs

A later `run-create` keeps your earlier Runs: their mail still wakes you, but
commands without `--run` use the newest Run, so pass `--run <id>` for an earlier
one. `run-use` keeps only the Run it names.
