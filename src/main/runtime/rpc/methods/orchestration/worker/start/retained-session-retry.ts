import { ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  isEquivalentPaneKey,
  parseWorkerTerminalPriorOwnerIds
} from '../../../../../orchestration/db/pane-key-match'
import {
  requireRetainedSessionOfRetry,
  type RetainedSessionPin
} from '../../../../../orchestration/db/worker-terminal/retained-session-of-retry'
import type {
  OrchestrationEntryCaller,
  OrchestrationPeerCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { WorkerStartInput } from './worker-start-input'

type RetainedSessionRuntime = Pick<
  OrcaRuntimeService,
  | 'getOrchestrationDb'
  | 'getOrchestrationDispatchAuthority'
  | 'getTerminalPaneKey'
  | 'getTerminalProcessIncarnation'
  | 'sleptAgentProcessIncarnation'
>

/**
 * `reuseRetainedSession` on a start this Orca runs: a paired Orca coordinating the Run asks for the
 * retry to run in the retried Dispatch's own session here, which only this host can name. The
 * session is pinned (row, pane, process) and authorized as an explicit `terminal` would be, by
 * `authorize`, the method's own peer access check; the claim and the bind recheck the pin.
 * Any other start here with the flag is refused, since a handle names a session only on its host.
 */
export function withRetainedSessionOfRetry(
  runtime: RetainedSessionRuntime,
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined,
  authorize: (resolved: WorkerStartInput, peer: OrchestrationPeerCaller) => WorkerStartInput
): WorkerStartInput {
  if (!params.reuseRetainedSession) {
    return params
  }
  if (params.on) {
    // The remote-owned route handles --on before this; only an older server's legacy path gets here.
    throw refused(
      `The server for --on ${params.on} is too old to retry in a retained session. Update Orca there, or retry without --same-session.`
    )
  }
  if (caller?.kind !== 'peer') {
    throw refused(
      '--same-session is only for --on; on this computer, pass the retained session with --terminal.'
    )
  }
  const db = runtime.getOrchestrationDb()
  const retryOf = params.retryOf!
  const resource = db.getWorkerTerminalResourceByOwner(retryOf)
  if (
    db.getDispatchContextById(retryOf)?.task_id !== params.task ||
    resource?.ownership_state !== 'owned'
  ) {
    throw refused(
      `Dispatch ${retryOf} has no retained session for Task ${params.task} on this server. Retry without --same-session.`
    )
  }
  // The same check an explicit --terminal gets: the handle's newest Dispatch is in this peer's Run.
  const authorized = authorize({ ...params, terminal: resource.terminal_handle }, caller)
  const { pane_key: paneKey, process_incarnation: incarnation, host_scope: hostScope } = resource
  if (!paneKey || !incarnation || !hostScope || !resource.worktree_id) {
    throw refused(
      `Dispatch ${retryOf}'s session has no process Orca can pin, so it cannot be retried in place. Retry without --same-session.`
    )
  }
  // The pane's newest assignee must be this row's last bound holder: the retried Dispatch, or, when
  // that attempt failed before its bind, the holder it reserved the row from.
  const newest = newestAssigneeDispatchId(db, resource.terminal_handle, paneKey)
  const holders = [...(parseWorkerTerminalPriorOwnerIds(resource.prior_owner_dispatch_ids) ?? [])]
  const lastBound = [...holders, retryOf]
    .toReversed()
    .find((id) => db.getDispatchContextById(id)?.assignee_handle)
  if (!newest || newest !== lastBound) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `The session Dispatch ${retryOf} retained was given to other work since${newest ? ` (Dispatch ${newest})` : ''}, so it is not that attempt's session any more. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const pin: RetainedSessionPin = {
    resourceId: resource.id,
    ownerDispatchId: retryOf,
    handle: resource.terminal_handle,
    paneKey,
    processIncarnation: incarnation,
    hostScope,
    worktreeId: resource.worktree_id
  }
  requireRetainedSessionOfRetry(db, pin)
  requireLiveRetainedSession(runtime, pin)
  return { ...authorized, terminal: pin.handle, retainedSessionOfRetry: pin }
}

/** The pinned session still runs in its pane: the same process, or the one Agent Sleep stopped there. */
export function requireLiveRetainedSession(
  runtime: Omit<RetainedSessionRuntime, 'getOrchestrationDb'>,
  pin: RetainedSessionPin
): void {
  const live = runtime.getOrchestrationDispatchAuthority(pin.handle)
  const paneKey = live?.paneKey ?? runtime.getTerminalPaneKey(pin.handle)
  const incarnation =
    runtime.sleptAgentProcessIncarnation(pin.handle) ??
    live?.processIncarnation ??
    runtime.getTerminalProcessIncarnation(pin.handle)
  const hostScope = live?.hostScope ? JSON.stringify(live.hostScope) : null
  if (
    !paneKey ||
    !isEquivalentPaneKey(paneKey, pin.paneKey) ||
    incarnation !== pin.processIncarnation ||
    hostScope !== pin.hostScope
  ) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `The session Dispatch ${pin.ownerDispatchId} retained is no longer running there (its process exited or was replaced). No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** The newest Dispatch given this terminal or its pane, as the peer access check reads it. */
function newestAssigneeDispatchId(
  db: OrchestrationDb,
  handle: string,
  paneKey: string
): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT of one column returns exactly that column.
  const row = db.db
    .prepare(
      `SELECT id FROM dispatch_contexts
       WHERE assignee_handle = ? OR assignee_pane_key = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(handle, paneKey) as { id: string } | undefined
  return row?.id
}

/** worker-start --on --same-session, before anything is reserved or sent: the server must take
 *  the flag, since an older one drops it and starts a fresh agent, and the retried attempt must be
 *  there. Returns the send option that pins the start to a server runtime advertising it then, as
 *  this check may have read a cached answer from an incarnation since restarted older. */
export async function admitRetainedSessionRetryOn(
  params: Pick<WorkerStartInput, 'reuseRetainedSession'>,
  serverName: string,
  attemptHere: unknown,
  serverSupports: (capability: string) => Promise<boolean>
): Promise<{ requiredCapability?: string }> {
  if (!params.reuseRetainedSession) {
    return {}
  }
  const reason =
    attemptHere !== undefined
      ? 'the retried attempt ran on this Orca, so that server has no session for it'
      : !(await serverSupports(ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY))
        ? 'that server is too old to retry in a retained session; update Orca there'
        : undefined
  if (reason) {
    throw refused(
      `--same-session cannot be used with --on ${serverName}: ${reason}, or retry without --same-session.`
    )
  }
  return { requiredCapability: ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY }
}

function refused(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}
