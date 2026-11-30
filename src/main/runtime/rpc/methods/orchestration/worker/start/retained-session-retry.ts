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
 * Resolves `reuseRetainedSession` on the execution host: finds `retryOf`'s retained session,
 * authorizes it through the method's declared peer access check, and pins `(resourceId, paneKey,
 * processIncarnation, hostScope)` for the claim, bind, and write fences.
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
    // Only an older server's legacy path reaches here; remote-owned handles --on before this.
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
  // Authorize the resolved terminal under the same peer access rule as an explicit --terminal.
  const authorized = authorize({ ...params, terminal: resource.terminal_handle }, caller)
  const { pane_key: paneKey, process_incarnation: incarnation, host_scope: hostScope } = resource
  if (!paneKey || !incarnation || !hostScope || !resource.worktree_id) {
    throw refused(
      `Dispatch ${retryOf}'s session has no process Orca can pin, so it cannot be retried in place. Retry without --same-session.`
    )
  }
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

/** Verifies the pinned live process still runs in its pane; fails closed if replaced or asleep. */
export function requireLiveRetainedSession(
  runtime: Omit<RetainedSessionRuntime, 'getOrchestrationDb'>,
  pin: RetainedSessionPin
): void {
  if (runtime.sleptAgentProcessIncarnation(pin.handle)) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `The session Dispatch ${pin.ownerDispatchId} retained is asleep; wake it or retry without --same-session. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const live = runtime.getOrchestrationDispatchAuthority(pin.handle)
  const paneKey = live?.paneKey ?? runtime.getTerminalPaneKey(pin.handle)
  const incarnation = live?.processIncarnation ?? runtime.getTerminalProcessIncarnation(pin.handle)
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

function newestAssigneeDispatchId(
  db: OrchestrationDb,
  handle: string,
  paneKey: string
): string | undefined {
  const row: unknown = db.db
    .prepare(
      `SELECT id FROM dispatch_contexts
       WHERE assignee_handle = ? OR assignee_pane_key = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(handle, paneKey)
  return row && typeof row === 'object' && 'id' in row && typeof row.id === 'string'
    ? row.id
    : undefined
}

/** Preflight for `worker-start --on --same-session`: refuses local retries and older servers,
 *  and returns `requiredCapability` so the send pins to a freshly verified capable runtime. */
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
