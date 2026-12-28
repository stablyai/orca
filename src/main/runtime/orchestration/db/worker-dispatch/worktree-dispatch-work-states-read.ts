// Off-main-thread orchestration SQLite read for host-scoped worktree dispatch completion states.
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { resolveWorktreeExecutionHost } from '#shared/bots/items/bot-item-open-worktrees'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { dispatchCompletionEpoch } from '../dispatch-context/dispatch-completion-epoch'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'
import { readCreatedWorktreeEffect } from '../../terminal-authority/release/terminal-less-worker-release'

type DispatchStatus = NonNullable<AgentStatusOrchestrationContext['dispatchStatus']>

export type WorktreeDispatchWorkState = {
  hasUnsettledDispatch: boolean
  latestDispatchStatus: DispatchStatus | null
  dispatchIds: string[]
}

export type WorktreeDispatchQueryTarget = {
  /** Host-qualified key (e.g. `runtimeWorktreePsRowKey(row)`); defaults to `worktreeId`. */
  key?: string
  worktreeId: string
  hostId?: string | null
  /** Current checkout creation epoch (ms); pre-creation settled dispatches are not inherited. */
  createdAt?: number
}

export type WorktreeDispatchReadResult = {
  statesByKey: Map<string, WorktreeDispatchWorkState>
  /** True when the orchestration DB query failed (distinct from an absent DB). */
  unavailable: boolean
}

const VALID_DISPATCH_STATUSES = new Set<string>([
  'pending',
  'dispatched',
  'completed',
  'failed',
  'circuit_broken'
])

const UNSETTLED_WORKER_STATES = new Set<string>([
  'starting',
  'ready',
  'start_unknown',
  'stopping',
  'stop_unknown'
])

const FAILED_WORKER_STATES = new Set<string>(['failed', 'stopped', 'abandoned'])

type RawDispatchRow = {
  dispatch_id: string
  worktree_id: string
  dispatch_status: string | null
  worker_state: string | null
  host_scope: string | null
  effects: string | null
  created_at: string | null
  settled_at: string | null
  source: 'local' | 'remote_attachment'
}

type NormalizedDispatchRow = {
  dispatchId: string
  worktreeId: string
  hostId: ExecutionHostId
  status: DispatchStatus
  unsettled: boolean
  /** Exact creation timestamp recorded when this dispatch created its worktree (null when targeting existing). */
  effectCreatedAt: number | null
  dispatchCreatedAtRaw: string | null
  dispatchCreatedEpoch: number
  sortEpoch: number
  /** True for settled rows missing an immutable `settled_at` (e.g. upgraded remote attachments). */
  hasUnknownSettlementTime: boolean
}

function parseDispatchStatus(value: unknown): DispatchStatus | null {
  return typeof value === 'string' && VALID_DISPATCH_STATUSES.has(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded by VALID_DISPATCH_STATUSES.
      (value as DispatchStatus)
    : null
}

function mapWorkerStateToStatus(workerState: string | null): DispatchStatus | null {
  if (!workerState) {
    return null
  }
  if (workerState === 'succeeded') {
    return 'completed'
  }
  if (UNSETTLED_WORKER_STATES.has(workerState)) {
    return 'dispatched'
  }
  if (FAILED_WORKER_STATES.has(workerState)) {
    return 'failed'
  }
  return null
}

function resolveDispatchRowHost(
  row: RawDispatchRow,
  createdEffect: ReturnType<typeof readCreatedWorktreeEffect>
): ExecutionHostId | null {
  const scope = readWorkerTerminalHostScope(createdEffect?.hostScope ?? row.host_scope)
  if (scope.kind === 'absent' || scope.kind === 'local') {
    return LOCAL_EXECUTION_HOST_ID
  }
  if (scope.kind === 'remote' && scope.targetId) {
    return toSshExecutionHostId(scope.targetId)
  }
  return null
}

function pickImmutableSortEpoch(row: Pick<RawDispatchRow, 'created_at' | 'settled_at'>): number {
  // Never read mutable `updated_at`: terminal release rewrites it after settlement.
  const settledEpoch = dispatchCompletionEpoch(row.settled_at)
  const createdEpoch = dispatchCompletionEpoch(row.created_at)
  if (settledEpoch !== null && (createdEpoch === null || settledEpoch >= createdEpoch)) {
    return settledEpoch
  }
  return createdEpoch ?? 0
}

function isRowFromPriorCheckout(
  row: NormalizedDispatchRow,
  checkoutCreatedAt: number | undefined
): boolean {
  if (checkoutCreatedAt === undefined) {
    return false
  }
  // A creating dispatch binds to the exact checkout instance timestamp it created.
  if (row.effectCreatedAt !== null) {
    return row.effectCreatedAt < checkoutCreatedAt
  }
  // A dispatch targeting an existing checkout cannot belong to a checkout created later.
  if (row.dispatchCreatedAtRaw === null || row.dispatchCreatedEpoch <= 0) {
    return false
  }
  // SQLite `datetime('now')` lacks sub-second precision; floor the boundary for whole-second values.
  const effectiveBoundary = row.dispatchCreatedAtRaw.includes('.')
    ? checkoutCreatedAt
    : Math.floor(checkoutCreatedAt / 1000) * 1000
  return row.dispatchCreatedEpoch < effectiveBoundary
}

function normalizeRawDispatchRow(raw: unknown): NormalizedDispatchRow | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading SQLite column fields with runtime string checks below.
  const row = raw as Partial<RawDispatchRow>
  if (typeof row.dispatch_id !== 'string' || typeof row.worktree_id !== 'string') {
    return null
  }
  const normalized: RawDispatchRow = {
    dispatch_id: row.dispatch_id,
    worktree_id: row.worktree_id,
    dispatch_status: typeof row.dispatch_status === 'string' ? row.dispatch_status : null,
    worker_state: typeof row.worker_state === 'string' ? row.worker_state : null,
    host_scope: typeof row.host_scope === 'string' ? row.host_scope : null,
    effects: typeof row.effects === 'string' ? row.effects : null,
    created_at: typeof row.created_at === 'string' ? row.created_at : null,
    settled_at: typeof row.settled_at === 'string' ? row.settled_at : null,
    source: row.source === 'remote_attachment' ? 'remote_attachment' : 'local'
  }
  const createdEffect = normalized.effects
    ? readCreatedWorktreeEffect(normalized.effects, normalized.worktree_id)
    : null
  const hostId = resolveDispatchRowHost(normalized, createdEffect)
  if (!hostId) {
    return null
  }
  const dispatchStatus = parseDispatchStatus(normalized.dispatch_status)
  const workerStatus = mapWorkerStateToStatus(normalized.worker_state)
  const unsettled =
    dispatchStatus === 'pending' ||
    dispatchStatus === 'dispatched' ||
    (normalized.worker_state !== null && UNSETTLED_WORKER_STATES.has(normalized.worker_state))
  const status = unsettled ? 'dispatched' : (dispatchStatus ?? workerStatus)
  if (!status) {
    return null
  }
  return {
    dispatchId: normalized.dispatch_id,
    worktreeId: normalized.worktree_id,
    hostId,
    status,
    unsettled,
    effectCreatedAt: createdEffect?.createdAt ?? null,
    dispatchCreatedAtRaw: normalized.created_at,
    dispatchCreatedEpoch: dispatchCompletionEpoch(normalized.created_at) ?? 0,
    sortEpoch: pickImmutableSortEpoch(normalized),
    hasUnknownSettlementTime: !unsettled && dispatchCompletionEpoch(normalized.settled_at) === null
  }
}

const DISPATCH_STATE_QUERY_SQL = `
  SELECT w.dispatch_id AS dispatch_id,
         (${WORKER_DISPATCH_WORKTREE_EXPR}) AS worktree_id,
         d.status AS dispatch_status,
         w.state AS worker_state,
         d.host_scope AS host_scope,
         w.effects AS effects,
         w.created_at AS created_at,
         d.completed_at AS settled_at,
         'local' AS source
    FROM json_each(?) AS target
    CROSS JOIN worker_dispatches AS w
      ON (${WORKER_DISPATCH_WORKTREE_EXPR}) = target.value
    LEFT JOIN dispatch_contexts AS d ON d.id = w.dispatch_id
   WHERE NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = w.dispatch_id)
  UNION ALL
  SELECT r.dispatch_id AS dispatch_id,
         r.worktree_id AS worktree_id,
         NULL AS dispatch_status,
         r.state AS worker_state,
         tr.host_scope AS host_scope,
         r.effects AS effects,
         r.created_at AS created_at,
         r.settled_at AS settled_at,
         'remote_attachment' AS source
    FROM json_each(?) AS target
    CROSS JOIN remote_dispatch_attachments AS r
      ON r.worktree_id = target.value
    LEFT JOIN worker_terminal_resources AS tr ON tr.owner_dispatch_id = r.dispatch_id
`

type NormalizedTarget = {
  key: string
  worktreeId: string
  hostId: ExecutionHostId
  createdAt?: number
}

/**
 * Batch-reads host-scoped orchestration dispatch settlements (including pending/starting retries
 * with `resolvedWorktreeId` and federated `remote_dispatch_attachments`) for queried worktrees.
 * Distinguishes absent DB (`connection === null`, `unavailable: false`) from query failure (`unavailable: true`).
 */
export function readWorktreeDispatchStates(
  connection: OrchestrationDbConnection | null,
  targets: readonly (string | WorktreeDispatchQueryTarget)[]
): WorktreeDispatchReadResult {
  const statesByKey = new Map<string, WorktreeDispatchWorkState>()
  if (!connection || targets.length === 0) {
    return { statesByKey, unavailable: false }
  }
  const normalizedTargets: NormalizedTarget[] = targets.map((entry) =>
    typeof entry === 'string'
      ? { key: entry, worktreeId: entry, hostId: LOCAL_EXECUTION_HOST_ID }
      : {
          key: entry.key ?? entry.worktreeId,
          worktreeId: entry.worktreeId,
          hostId: resolveWorktreeExecutionHost(entry.hostId),
          createdAt: entry.createdAt
        }
  )
  const uniqueIds = [...new Set(normalizedTargets.map((target) => target.worktreeId))]
  const idsJson = JSON.stringify(uniqueIds)
  let rawRows: unknown[]
  try {
    rawRows = connection.db.prepare(DISPATCH_STATE_QUERY_SQL).all(idsJson, idsJson)
  } catch {
    return { statesByKey, unavailable: true }
  }
  const rowsByHostAndWorktree = new Map<string, NormalizedDispatchRow[]>()
  for (const raw of rawRows) {
    const row = normalizeRawDispatchRow(raw)
    if (!row) {
      continue
    }
    const bucketKey = `${row.hostId}\0${row.worktreeId}`
    const bucket = rowsByHostAndWorktree.get(bucketKey)
    if (bucket) {
      bucket.push(row)
    } else {
      rowsByHostAndWorktree.set(bucketKey, [row])
    }
  }
  for (const target of normalizedTargets) {
    const rows = rowsByHostAndWorktree.get(`${target.hostId}\0${target.worktreeId}`)
    if (!rows || rows.length === 0) {
      continue
    }
    const matching = rows
      .filter((row) => !isRowFromPriorCheckout(row, target.createdAt))
      .sort((a, b) => b.sortEpoch - a.sortEpoch || b.dispatchId.localeCompare(a.dispatchId))
    if (matching.length === 0) {
      continue
    }
    // Upgraded rows with NULL settled_at have unknown settlement ordering; fail closed when competing outcomes exist.
    const ambiguousSettlement =
      matching.some((row) => row.hasUnknownSettlementTime) &&
      matching.some((row) => row.status !== 'completed')
    statesByKey.set(target.key, {
      hasUnsettledDispatch: matching.some((row) => row.unsettled),
      latestDispatchStatus: ambiguousSettlement ? 'failed' : matching[0]!.status,
      dispatchIds: matching.map((row) => row.dispatchId)
    })
  }
  return { statesByKey, unavailable: false }
}
