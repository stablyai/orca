import type { Bot } from '../../../../../shared/bot-types'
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
import {
  acquirePendingLocalBotSlot,
  beginRemoteBotAllowanceSend,
  effectiveGrantedRemoteBotAllowance,
  finishRemoteBotAllowanceSend,
  getPendingLocalBotSlots,
  nextRemoteBotAllowanceRevision,
  recordPeerReportedBotOccupiedSlots,
  shouldSyncRemoteBotAllowance
} from './remote-bot-allowance-state'

export {
  acquirePendingLocalBotSlot,
  beginRemoteBotAllowanceSend,
  effectiveGrantedRemoteBotAllowance,
  finishRemoteBotAllowanceSend,
  getPendingLocalBotSlots,
  nextRemoteBotAllowanceRevision,
  recordPeerReportedBotOccupiedSlots,
  shouldSyncRemoteBotAllowance
}

type BotPolicyRuntime = {
  bots?: { list(): Bot[] }
  getOrchestrationDispatchAuthority?: OrcaRuntimeService['getOrchestrationDispatchAuthority']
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
  const pendingLocal = getPendingLocalBotSlots(db, policy.botId)
  const persistedTotal = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  const persistedOutside = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    excludeEnvironmentId: environmentId,
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  const openEnvIds = listOpenPeerEnvironmentIdsForBot(db, policy.botId, environmentId)
  let unreportedOutside = 0
  for (const otherEnvId of openEnvIds) {
    if (otherEnvId === environmentId) {
      continue
    }
    const granted = effectiveGrantedRemoteBotAllowance(db, otherEnvId, policy.botId)
    if (granted.reportedOccupiedSlots === null) {
      continue
    }
    const occupiedOutsideOther = countOccupiedBotWorkerSlots(db, {
      botId: policy.botId,
      excludeEnvironmentId: otherEnvId,
      resolveLegacyBotId: policy.resolveLegacyBotId
    })
    const occupiedOnOther = Math.max(0, persistedTotal - occupiedOutsideOther)
    unreportedOutside += Math.max(0, granted.reportedOccupiedSlots - occupiedOnOther)
  }
  const totalOccupied = persistedTotal + pendingLocal + unreportedOutside
  const occupiedOutside = persistedOutside + pendingLocal + unreportedOutside
  const occupiedHere = Math.max(0, persistedTotal - persistedOutside)
  const remaining = Math.max(0, policy.limit - totalOccupied)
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
