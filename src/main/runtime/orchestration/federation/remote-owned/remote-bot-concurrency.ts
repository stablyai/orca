import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { RemoteOwnedPeerRun } from '../../../../../shared/orchestration/remote-owned-wire'
import { resolveBotWorkerConcurrencyPolicy } from '../../../../bots/bot-worker-limit'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RemoteDispatchRow } from '../../db/remote-owned/remote-dispatch-records'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import {
  countOccupiedBotWorkerSlots,
  type BotWorkerConcurrencyPolicy
} from '../../db/worker-dispatch/bot-worker-concurrency'

type BotPolicyRuntime = {
  bots?: OrcaRuntimeService['bots']
  getOrchestrationDispatchAuthority?: OrcaRuntimeService['getOrchestrationDispatchAuthority']
}

type PeerAllowanceState = {
  hasConfirmed: boolean
  confirmedLimit: number | null
  confirmedRevision: number
  inFlightLimits: Set<{ limit: number | null }>
}

const allowanceStateByDb = new WeakMap<OrchestrationDb, Map<string, PeerAllowanceState>>()
const revisionByDb = new WeakMap<OrchestrationDb, Map<string, number>>()

function allowanceKey(environmentId: string, botId: string): string {
  return `${environmentId}\n${botId}`
}

function getOrCreateAllowanceState(
  db: OrchestrationDb,
  environmentId: string,
  botId: string
): PeerAllowanceState {
  let byKey = allowanceStateByDb.get(db)
  if (!byKey) {
    byKey = new Map()
    allowanceStateByDb.set(db, byKey)
  }
  const key = allowanceKey(environmentId, botId)
  let state = byKey.get(key)
  if (!state) {
    state = {
      hasConfirmed: false,
      confirmedLimit: null,
      confirmedRevision: 0,
      inFlightLimits: new Set()
    }
    byKey.set(key, state)
  }
  return state
}

/** Monotonic per-Bot allowance revision so out-of-order RPCs never overwrite a newer peer limit. */
export function nextRemoteBotAllowanceRevision(db: OrchestrationDb, botId: string): number {
  let map = revisionByDb.get(db)
  if (!map) {
    map = new Map()
    revisionByDb.set(db, map)
  }
  const next = Math.max(Date.now(), (map.get(botId) ?? 0) + 1)
  map.set(botId, next)
  return next
}

/** Marks an allowance header send in flight so concurrent syncs never skip on stale cache state. */
export function beginRemoteBotAllowanceSend(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  limit: number | null
): { limit: number | null } {
  const token = { limit }
  getOrCreateAllowanceState(db, environmentId, botId).inFlightLimits.add(token)
  return token
}

/** Finishes an in-flight allowance send; updates confirmed state only on non-stale acceptance. */
export function finishRemoteBotAllowanceSend(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  token: { limit: number | null },
  accepted: boolean,
  revision?: number
): void {
  const state = getOrCreateAllowanceState(db, environmentId, botId)
  state.inFlightLimits.delete(token)
  if (!accepted) {
    return
  }
  if (revision !== undefined && revision < state.confirmedRevision) {
    return
  }
  state.hasConfirmed = true
  state.confirmedLimit = token.limit
  if (revision !== undefined) {
    state.confirmedRevision = Math.max(state.confirmedRevision, revision)
  }
}

/** Highest allowance currently confirmed or in flight for `(environmentId, botId)`. */
export function effectiveGrantedRemoteBotAllowance(
  db: OrchestrationDb,
  environmentId: string,
  botId: string
): { known: boolean; limit: number | null } {
  const state = allowanceStateByDb.get(db)?.get(allowanceKey(environmentId, botId))
  if (!state || (!state.hasConfirmed && state.inFlightLimits.size === 0)) {
    return { known: false, limit: null }
  }
  let maxLimit: number | null = state.hasConfirmed ? state.confirmedLimit : 0
  if (state.hasConfirmed && state.confirmedLimit === null) {
    return { known: true, limit: null }
  }
  for (const entry of state.inFlightLimits) {
    if (entry.limit === null) {
      return { known: true, limit: null }
    }
    maxLimit = maxLimit === null ? null : Math.max(maxLimit, entry.limit)
  }
  return { known: true, limit: maxLimit }
}

/** Returns true when `environmentId` has not yet confirmed `nextLimit` or has sends in flight. */
export function shouldSyncRemoteBotAllowance(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  nextLimit: number | null,
  force = false
): boolean {
  if (force) {
    return true
  }
  const state = allowanceStateByDb.get(db)?.get(allowanceKey(environmentId, botId))
  if (!state || !state.hasConfirmed || state.inFlightLimits.size > 0) {
    return true
  }
  return state.confirmedLimit !== nextLimit
}

/** Resolves the coordinating Bot's concurrency policy for a known Bot ID. */
export function resolveBotConcurrencyPolicyById(
  runtime: BotPolicyRuntime,
  db: OrchestrationDb,
  botId: string | null | undefined
): BotWorkerConcurrencyPolicy | undefined {
  if (!botId || !runtime.bots) {
    return undefined
  }
  return resolveBotWorkerConcurrencyPolicy(runtime, db, {
    botId,
    creator: { kind: 'system' }
  })
}

/** Resolves the coordinating Bot's concurrency policy for a recorded remote Dispatch. */
export function resolveRemoteDispatchBotPolicy(
  runtime: BotPolicyRuntime,
  db: OrchestrationDb,
  record: RemoteDispatchRow | undefined
): BotWorkerConcurrencyPolicy | undefined {
  if (!record || !runtime.bots) {
    return undefined
  }
  return resolveBotWorkerConcurrencyPolicy(runtime, db, {
    botId: record.bot_id,
    runId: record.run_id,
    creator:
      record.creator_orca_session_id && isOrcaSessionId(record.creator_orca_session_id)
        ? { kind: 'session', orcaSessionId: record.creator_orca_session_id }
        : { kind: 'system' }
  })
}

/** Returns one open remote Run link per distinct paired server that has work for `botId`. */
export function listOpenRemoteRunLinksByEnvironmentForBot(
  db: OrchestrationDb,
  botId: string,
  excludeEnvironmentId?: string
): RemoteRunLinkRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT l.* over remote_run_links matches RemoteRunLinkRow.
  const rows = db.db
    .prepare(
      `SELECT l.*
       FROM remote_run_links l
       WHERE l.state = 'open'
         AND (
           EXISTS (
             SELECT 1 FROM remote_placements p
             WHERE p.conversation_id = l.conversation_id AND p.bot_id = ?
           )
           OR EXISTS (
             SELECT 1 FROM remote_dispatches rd
             WHERE rd.conversation_id = l.conversation_id AND rd.bot_id = ?
           )
           OR EXISTS (
             SELECT 1 FROM remote_follow_up_holds h
             WHERE h.conversation_id = l.conversation_id AND h.bot_id = ?
           )
         )
       ORDER BY l.environment_id ASC, l.created_at DESC`
    )
    .all(botId, botId, botId) as RemoteRunLinkRow[]
  const seen = new Set<string>()
  const unique: RemoteRunLinkRow[] = []
  for (const row of rows) {
    if (excludeEnvironmentId && row.environment_id === excludeEnvironmentId) {
      continue
    }
    if (seen.has(row.environment_id)) {
      continue
    }
    seen.add(row.environment_id)
    unique.push(row)
  }
  return unique
}

function listOpenPeerEnvironmentIdsForBot(
  db: OrchestrationDb,
  botId: string,
  includeEnvironmentId: string
): string[] {
  const envSet = new Set(
    listOpenRemoteRunLinksByEnvironmentForBot(db, botId).map((link) => link.environment_id)
  )
  envSet.add(includeEnvironmentId)
  return [...envSet].sort()
}

/**
 * Computes the per-server concurrency allowance for `environmentId` by partitioning global free
 * slots disjointly across all open paired servers for this Bot, so `local + sum(allowances) <= limit`
 * even when multiple paired servers spawn nested helpers concurrently.
 */
export function effectivePeerBotConcurrency(
  db: OrchestrationDb,
  environmentId: string,
  policy: BotWorkerConcurrencyPolicy | undefined,
  options?: { withRevision?: boolean }
): RemoteOwnedPeerRun['botConcurrency'] {
  if (!policy) {
    return undefined
  }
  const revision = options?.withRevision
    ? nextRemoteBotAllowanceRevision(db, policy.botId)
    : undefined
  if (policy.limit === undefined) {
    return {
      botId: policy.botId,
      botLabel: policy.botLabel,
      limit: null,
      ...(revision !== undefined ? { revision } : {})
    }
  }
  const totalOccupied = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  const occupiedOutside = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    excludeEnvironmentId: environmentId,
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  const occupiedHere = Math.max(0, totalOccupied - occupiedOutside)
  const remaining = Math.max(0, policy.limit - totalOccupied)
  const openEnvIds = listOpenPeerEnvironmentIdsForBot(db, policy.botId, environmentId)
  const peerCount = Math.max(1, openEnvIds.length)
  const idx = openEnvIds.indexOf(environmentId)
  const extra =
    peerCount === 1
      ? remaining
      : Math.floor(remaining / peerCount) + (idx !== -1 && idx < remaining % peerCount ? 1 : 0)
  const allowance = Math.min(Math.max(0, policy.limit - occupiedOutside), occupiedHere + extra)
  return {
    botId: policy.botId,
    botLabel: policy.botLabel,
    limit: allowance,
    ...(revision !== undefined ? { revision } : {})
  }
}
