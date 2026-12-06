# Recovery and cleanup

## Recover a completion or question after a runtime outage

`worker_done` retries an unavailable runtime for up to two minutes while the CLI command is running. `ask` has no equivalent outage retry window. Neither command leaves a local outbox to send the request after it exits. A transport failure can mean the host never received the request, or that it committed the request and its reply was lost.

Keep the original command and any recovery request ID. When Orca returns, follow the error's recovery instructions from the same worker on the same host. Use `orchestration request-show` to inspect a reported ID, and replay the exact command with its `--retry-request` only as directed. For an accepted question with a message ID, `ask --resume <message_id>` waits on the existing question. A wait timeout does not cancel it.

As coordinator, use `check --wait --json` to identify the outcome. `ok: true` with `result.timedOut: true` is a wait timeout. `ok: false` is a failed check. After reconnecting, inspect the exact Dispatch with `worker-show`, and use `worker-read` where available to see what the worker did. If evidence shows it finished but the Task is still unsettled, ask the original worker to recover its completion before starting replacement work. If the original worker has exited and the Dispatch is still unsettled, report the Task and the available evidence to the user. Retry on the same Task only once its latest attempt is confirmed failed or stopped, the cause has changed, and the original work still needs to be performed.

Act only on proof. `worker-list --run <run_id> --include-remote` gives
each worker's liveness and `next`; follow it.

Retry a failed or stopped attempt on the same Task; `--spec` would create a new
one. Placement is not inherited:

```text
ORCA orchestration worker-start --task <task_id> --retry-of <dispatch_id> --worktree <placement> --agent <agent>
```

An attempt that ran on a paired server may be retried on that server, or here
once it is settled, and nowhere else. Choose between the two with "Which
machine" in `references/placement-and-remote.md`, which also covers a machine
the user named earlier. A retry or a fresh start here carries
`--environment local`; one on a server carries `--on <server>` instead.

`--retry-of` names the newest failed attempt. Retry only after the cause
changes; the same start against an unchanged failure (an unreachable host)
fails the same way, so report it instead.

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
blocker; do not blindly repeat stop, retry, or start fresh.

If the user explicitly cancels one isolated lane and asks to discard its draft, match the execution host, workspace and canonical checkout, branch, owning Task, and Dispatch to that lane. Confirm that the worker and any helpers have actually exited and that the resources belong exclusively to the cancelled lane. Preserve peers, shared resources, user-retained terminals, and anything with uncertain exit or ownership. Recheck before any authorized removal and stop if new ownership appears. Keep the Task and Dispatch history and record what stopped, what was discarded, and what was preserved. Resume or replace the cancelled work only with renewed user authorization.

For explicit intentional abandonment, use
`ORCA orchestration worker-abandon --dispatch <dispatch_id>` to fence and
settle the assignment while retaining possibly-live resources. This does not
cancel physical work or prove exit; never silently substitute it for cancellation.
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
