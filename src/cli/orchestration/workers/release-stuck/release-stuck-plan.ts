import { isRequestUnsent } from '../../../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../../../runtime/connection/types'

export const SETTLED_WORKER_STATES: ReadonlySet<string> = new Set([
  'succeeded',
  'failed',
  'stopped',
  'abandoned'
])

/** What this command reads of a workerList row; hostScope is not on the wire, so host comes from the projection. */
export type StuckListRow = {
  dispatchId: string
  workerState: string
  terminalState: string | null
  server?: unknown
  projection?: {
    host?: { kind?: string; id?: string | null } | null
    liveness?: { verdict?: string } | null
  } | null
}

export type ExclusionGroup = 'running_now' | 'still_working' | 'host_unreadable' | 'paired_server'

export type StuckPlan = {
  /** Stuck rows the listing found, excluded ones included. */
  total: number
  candidates: string[]
  excluded: Record<ExclusionGroup, string[]>
  remoteUnsupported: Map<string, string[]>
  changedDuringListing: string[]
}

export function emptyStuckPlan(): StuckPlan {
  return {
    total: 0,
    candidates: [],
    excluded: { running_now: [], still_working: [], host_unreadable: [], paired_server: [] },
    remoteUnsupported: new Map(),
    changedDuringListing: []
  }
}

/** Stuck-only first, so fallback pages never count rows that aren't stuck. */
export function addListedRow(plan: StuckPlan, row: StuckListRow, frozenMembership: boolean): void {
  if (row.terminalState !== 'release_unknown') {
    if (frozenMembership) {
      plan.changedDuringListing.push(row.dispatchId)
    }
    return
  }
  plan.total += 1
  const host = row.projection?.host
  if (row.server !== undefined) {
    plan.excluded.paired_server.push(row.dispatchId)
  } else if (!host || !host.id || host.id === 'unknown') {
    plan.excluded.host_unreadable.push(row.dispatchId)
  } else if (host.kind === 'remote') {
    const ids = plan.remoteUnsupported.get(host.id) ?? []
    ids.push(row.dispatchId)
    plan.remoteUnsupported.set(host.id, ids)
  } else if (host.kind !== 'local') {
    plan.excluded.host_unreadable.push(row.dispatchId)
  } else if (!SETTLED_WORKER_STATES.has(row.workerState)) {
    plan.excluded.still_working.push(row.dispatchId)
  } else if (row.projection?.liveness?.verdict === 'live') {
    plan.excluded.running_now.push(row.dispatchId)
  } else {
    plan.candidates.push(row.dispatchId)
  }
}

/** What this command reads of a workerShow answer. */
export type StuckShowResult = {
  worker?: { state?: string } | null
  projection?: {
    host?: { kind?: string } | null
    liveness?: { verdict?: string } | null
  } | null
  terminalResource?: { releaseState?: string | null; ownerDispatchId?: string | null } | null
  observation?: { status?: string } | null
}

export type RecheckSkip = 'changed' | 'running_now' | 'still_working'

/** The fresh per-row check: either liveness reading saying live is enough to skip. */
export function recheckSkip(dispatchId: string, show: StuckShowResult): RecheckSkip | null {
  const resource = show.terminalResource
  if (resource?.releaseState !== 'unknown' || resource.ownerDispatchId !== dispatchId) {
    return 'changed'
  }
  if (show.observation?.status === 'live' || show.projection?.liveness?.verdict === 'live') {
    return 'running_now'
  }
  if (!SETTLED_WORKER_STATES.has(show.worker?.state ?? '')) {
    return 'still_working'
  }
  return show.projection?.host?.kind === 'local' ? null : 'changed'
}

export type ReleaseReceipt = {
  state: string
  reason?: string
  processAction?: string
}

export type ReceiptOutcome =
  | { outcome: 'released' | 'already_released' | 'pending' }
  | { outcome: 'still_stuck'; stuckReason: 'exit_unproven' | 'identity_unproven' }
  | { outcome: 'kept'; reason: string }

export function receiptOutcome(receipt: ReleaseReceipt): ReceiptOutcome {
  switch (receipt.state) {
    case 'released':
      return { outcome: 'released' }
    case 'already_released':
      return { outcome: 'already_released' }
    case 'release_pending':
      return { outcome: 'pending' }
    case 'release_unknown':
      return { outcome: 'still_stuck', stuckReason: 'exit_unproven' }
    case 'retained':
      return receipt.reason === 'identity_unproven'
        ? { outcome: 'still_stuck', stuckReason: 'identity_unproven' }
        : { outcome: 'kept', reason: receipt.reason ?? 'unknown' }
    default:
      return { outcome: 'kept', reason: receipt.state }
  }
}

export type ReleaseErrorClass =
  | { kind: 'incompatible' }
  | { kind: 'failed'; code: string; stop: boolean }
  | { kind: 'unsent'; code: string }
  | { kind: 'unresolved'; code: string }

/**
 * Order matters: RuntimeRpcFailureError extends RuntimeClientError. Only a runtime answer or a
 * provably unsent request is known not to be running still; everything else stops the run.
 */
export function classifyReleaseError(error: unknown): ReleaseErrorClass {
  const code = error instanceof RuntimeClientError ? error.code : 'unexpected_error'
  if (code === 'orchestration_migration_required') {
    return { kind: 'incompatible' }
  }
  if (error instanceof RuntimeRpcFailureError) {
    return { kind: 'failed', code, stop: code === 'forbidden' }
  }
  if (isRequestUnsent(error)) {
    return { kind: 'unsent', code }
  }
  return { kind: 'unresolved', code }
}

/** A read-only show cannot leave work running, so only a runtime answer is a per-row failure. */
export function classifyShowError(
  error: unknown
): { kind: 'changed' } | { kind: 'failed'; code: string } | { kind: 'unsent'; code: string } {
  if (error instanceof RuntimeRpcFailureError) {
    return error.code === 'dispatch_not_found'
      ? { kind: 'changed' }
      : { kind: 'failed', code: error.code }
  }
  return {
    kind: 'unsent',
    code: error instanceof RuntimeClientError ? error.code : 'unexpected_error'
  }
}

export const SLOW_UNPROVEN_MS = 2_500
export const SLOW_UNPROVEN_STOP_COUNT = 3
export const UNSENT_STOP_COUNT = 3
