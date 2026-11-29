import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { RemoteOwnedPeerRun } from '../../../../../shared/orchestration/remote-owned-wire'
import { resolveBotWorkerConcurrencyPolicy } from '../../../../bots/bot-worker-limit'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  getRemoteDispatch,
  isRemoteDispatchActive,
  type RemoteDispatchRow
} from '../../db/remote-owned/remote-dispatch-records'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { addRemoteFollowUpSlotHold } from '../../db/worker-dispatch/bot-worker-follow-up-holds'
import {
  assertBotWorkerConcurrencyLimit,
  countOccupiedBotWorkerSlots,
  type BotWorkerConcurrencyPolicy
} from '../../db/worker-dispatch/bot-worker-concurrency'

type BotPolicyRuntime = {
  bots?: OrcaRuntimeService['bots']
  getOrchestrationDispatchAuthority?: OrcaRuntimeService['getOrchestrationDispatchAuthority']
}

const lastSentLimitByDb = new WeakMap<OrchestrationDb, Map<string, number | null>>()

function allowanceCacheKey(environmentId: string, botId: string): string {
  return `${environmentId}\n${botId}`
}

/** Records the effective per-server limit last accepted by `environmentId` for `botId`. */
export function noteSentRemoteBotAllowance(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  limit: number | null
): void {
  let cache = lastSentLimitByDb.get(db)
  if (!cache) {
    cache = new Map()
    lastSentLimitByDb.set(db, cache)
  }
  cache.set(allowanceCacheKey(environmentId, botId), limit)
}

/** Returns true when `environmentId` has not yet been sent `nextLimit` for `botId`. */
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
  const cache = lastSentLimitByDb.get(db)
  const key = allowanceCacheKey(environmentId, botId)
  if (!cache || !cache.has(key)) {
    return true
  }
  return cache.get(key) !== nextLimit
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

/**
 * Computes the remaining shared-quota allowance a paired server may use for this Bot:
 * `max(0, limit - occupiedOutsideThisServer)`. Workers on this home host and on other paired
 * servers count against `occupiedOutsideThisServer`, so the paired server enforces the true
 * cross-host remainder locally (including for nested helper spawns).
 */
export function effectivePeerBotConcurrency(
  db: OrchestrationDb,
  environmentId: string,
  policy: BotWorkerConcurrencyPolicy | undefined
): RemoteOwnedPeerRun['botConcurrency'] {
  if (!policy) {
    return undefined
  }
  if (policy.limit === undefined) {
    return {
      botId: policy.botId,
      botLabel: policy.botLabel,
      limit: null
    }
  }
  const occupiedOutside = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    excludeEnvironmentId: environmentId,
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  return {
    botId: policy.botId,
    botLabel: policy.botLabel,
    limit: Math.max(0, policy.limit - occupiedOutside)
  }
}

/**
 * Enforces the Bot's concurrency limit on the coordinating host before forwarding an
 * `orchestration.send` follow-up to a settled remote Dispatch, and holds an in-memory slot until
 * the remote response is seeded locally so concurrent starts cannot race past the limit.
 */
export function acquireRemoteFollowUpSlotHold(
  runtime: BotPolicyRuntime,
  db: OrchestrationDb,
  args: { dispatchId?: string; environmentId: string }
): { botId: string; release: () => void } | undefined {
  if (!args.dispatchId) {
    return undefined
  }
  const record = getRemoteDispatch(db, args.dispatchId)
  if (!record || isRemoteDispatchActive(record)) {
    return undefined
  }
  const policy = resolveRemoteDispatchBotPolicy(runtime, db, record)
  if (!policy) {
    return undefined
  }
  assertBotWorkerConcurrencyLimit(db, policy)
  return {
    botId: policy.botId,
    release: addRemoteFollowUpSlotHold(db, {
      botId: policy.botId,
      environmentId: args.environmentId
    })
  }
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
         )
       ORDER BY l.created_at DESC`
    )
    .all(botId, botId) as RemoteRunLinkRow[]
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
