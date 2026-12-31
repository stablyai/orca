# Recovery and cleanup

Act only on proof. `worker-list --run <run_id> --include-remote` gives
each worker's liveness and `next`; follow it.

Retry a failed or stopped attempt on the same Task; `--spec` would create a new
one. Placement is not inherited:

```text
ORCA orchestration worker-start --task <task_id> --retry-of <dispatch_id> --worktree <placement> --agent <agent>
```

An attempt that ran on a paired server may be retried on that server, or here
once it is settled, and nowhere else. Choose between the two with "Which
machine" in the `placement-and-remote` reference, which also covers a machine
the user named earlier. A retry or a fresh start here carries
`--environment local`; one on a server carries `--on <server>` instead.

`--retry-of` names the newest failed attempt. Retry only after the cause
changes; the same start against an unchanged failure (an unreachable host)
fails the same way, so report it instead.

Never retry, replace or restart work the user cancelled, such as a Task with
result `cancelled`, unless the user asks for it again; Orca does not refuse it.

A worker started without `--on`, `--model` or `--terminal` may retry itself on the
next agent in its fallback list when its agent hits a usage limit, waits on
a sign-in, cannot start, ends mid-turn, makes no progress for 10 minutes with
no tool running, or finds its provider unavailable. With no `--fallback-agent` the list is the host's shared Fallback
agents setting; `--fallback-agent a,b` replaces it for that worker and
`--fallback-agent none` turns it off. An entry may name a model and effort as
`agent[:model[@effort]]`, for example `claude:opus@high,claude:sonnet,codex`. Only a "Worker moved to fallback agent" status means it did: wait for
the report of the Dispatch it names instead of retrying. A usual stop report
means no fallback worker started; act on it as usual. A "Worker could not
move to a fallback agent" escalation names the Dispatch to retry; when it
says a start may still be running, check `worker-show` on that Dispatch
before any retry.

`worker-stop` exits 1 with `stop_unknown` when it cannot prove the agent
stopped; check `worker-show` before acting again.

`orchestration reset` deletes coordination state; run it only when the user
gives that state up.

## User-directed recovery after the breaker

After three failed starts in one `--retry-of` chain, the Dispatch circuit-breaks
and the Task fails. A worker's own failed report does not advance that count.
Report the failure and stop automatic retries; never route around the breaker
with a new Run or Task, or reset its count, including on restart.

Only when the user explicitly asks to retry or reassign this Task may its Run's
current coordinator reopen the **same Task**. Use `worker-list` above to find
every retained attempt, then inspect each:

```text
ORCA orchestration worker-show --dispatch <dispatch_id>
ORCA orchestration worker-read --dispatch <dispatch_id>
```

Silence, a startup timeout, or `unverifiable` liveness alone never proves exit or
authorizes autonomous stop, abandon, retry, or release.

For explicit user cancellation of an unsettled attempt, including an unknown
start, request `ORCA orchestration worker-stop --dispatch <dispatch_id>`.
Prior exit is not required: guarded stop can attempt cancellation of an exact
owned live agent or one with exact identity but unverifiable liveness. Respect
identity, custody, and Keep open refusals; never close or reuse an unknown or
user-owned process. Claim cancellation only on a confirmed stopped result. On
`stop_unknown`, inspect `worker-show` and the receipt, then report the unresolved
blocker; do not blindly repeat stop, retry, or start fresh. After a confirmed
stop, record the cancellation:

```text
ORCA orchestration task-update --id <task_id> --status failed --result cancelled --run <owning_run_id>
```

For explicit intentional abandonment, use
`ORCA orchestration worker-abandon --dispatch <dispatch_id>` to fence and
settle the assignment while retaining possibly-live resources. This does not
cancel physical work or prove exit; never silently substitute it for cancellation.
Afterwards `worker-stop` cannot stop that agent, which may keep changing files;
the receipt's `warning` says how to check it and stop it by hand.
A same-runtime in-flight stop must finish first. Reopen only after the Dispatch
is settled; never reuse an unproven or still-busy predecessor.

An already-failed start can still own a live terminal; stop/abandon does not close
it. For reclaimable failed-start terminals you are replacing, use
`ORCA orchestration worker-release --dispatch <dispatch_id>`; follow the
receipt's exact recovery action for `release_pending` or `release_unknown`, never
`terminal close`. Preserve the selected proven reusable agent with
`worker-keep-open` by its Dispatch ID; preserve user-taken-over and unproven
terminals. A fresh start without `--retry-of` does not clean up its
predecessor's terminal.

Reopen and start the same Task in its owning Run:

```text
ORCA orchestration task-update --id <task_id> --status ready --run <owning_run_id>
ORCA orchestration worker-start --task <task_id> --run <owning_run_id> --worktree <placement> --agent <agent>
```

This fresh series starts at zero. The broken Dispatch and its failure count stay
in history; `--retry-of` that Dispatch is still refused after reopening.

To reuse a proven existing agent whose previous work is settled, replace the
start command with:

```text
ORCA orchestration worker-start --task <task_id> --run <owning_run_id> --terminal <agent_terminal_handle>
```

It starts in that terminal's workspace; omit `--agent`, `--model`, `--effort`, and
new-worktree creation. Follow [Placement and remote execution](placement-and-remote.md)
for execution-host selection and Dispatch-addressed follow-ups. After starting
independent work, end your turn; Orca wakes you. Follow a receipt's `next` action.

## Discard one cancelled worker's draft

A cancellation alone does not permit deletion. Remove the worker's worktree only
when all of this is proven; otherwise keep it and report what is missing:

- The user asked to discard this draft, and its Task, Dispatch, host, worktree and
  branch (`worker-show`, `worktree show`) are exactly the ones the user meant.
- The worktree was created for this worker, not reused or shared.
- The worker and all its helpers are `exited`. A `stopped` state with
  `processAction: none` is no proof, nor is a stop receipt with `helperStopError`,
  `helperWarning`, or a helper that is `kept_open`, `starting` or `unconfirmed`.
- No other worker, agent, terminal or worktree on that host uses the checkout or
  the branch. `worker-list` with `scope.source: bound` shows only your own Run.

Check again right before removing, then remove only that worktree with
`ORCA worktree rm`. Delete its branch only when the user asked for that too.
