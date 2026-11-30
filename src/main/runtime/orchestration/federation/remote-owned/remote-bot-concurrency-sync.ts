import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import {
  BOT_WORKER_LIMIT_REACHED_CODE,
  countOccupiedBotWorkerSlots
} from '../../db/worker-dispatch/bot-worker-concurrency'
import { OrchestrationError } from '../../orchestration-error'
import { callRemoteOwnedServer, type RemoteOwnedRuntime } from './remote-owned-calls'
import {
  acquirePendingLocalBotSlot,
  effectiveGrantedRemoteBotAllowance,
  effectivePeerBotConcurrency,
  getPendingLocalBotSlots,
  listOpenRemoteRunLinksByEnvironmentForBot,
  recordPeerReportedBotOccupiedSlots,
  resolveBotConcurrencyPolicyById,
  shouldSyncRemoteBotAllowance
} from './remote-bot-concurrency'

const ALLOWANCE_SYNC_TIMEOUT_MS = 5_000

function parsePeerBotOccupiedSlots(answer: unknown, botId: string): number | null {
  if (!answer || typeof answer !== 'object') {
    return null
  }
  const info = Reflect.get(answer, 'peerBotConcurrency')
  if (!info || typeof info !== 'object') {
    return null
  }
  if (Reflect.get(info, 'botId') !== botId) {
    return null
  }
  const occupied = Reflect.get(info, 'occupiedSlots')
  if (typeof occupied !== 'number' || !Number.isInteger(occupied) || occupied < 0) {
    return null
  }
  return occupied
}

type SyncSlot = {
  running: Promise<void>
  dirty: boolean
  force: boolean
  lastError: unknown
}

const syncSlotsByDb = new WeakMap<OrchestrationDb, Map<string, SyncSlot>>()

function syncSlotKey(environmentId: string, botId: string): string {
  return `${environmentId}\n${botId}`
}

async function syncOnePeerAllowance(
  runtime: RemoteOwnedRuntime,
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  botId: string,
  options: { force: boolean }
): Promise<{ ok: boolean; error?: unknown }> {
  let slots = syncSlotsByDb.get(db)
  if (!slots) {
    slots = new Map()
    syncSlotsByDb.set(db, slots)
  }
  const key = syncSlotKey(link.environment_id, botId)
  const existing = slots.get(key)
  if (existing) {
    existing.dirty = true
    existing.force = existing.force || options.force
    await existing.running
    return existing.lastError ? { ok: false, error: existing.lastError } : { ok: true }
  }
  const slot: SyncSlot = {
    running: Promise.resolve(),
    dirty: true,
    force: options.force,
    lastError: undefined
  }
  slot.running = (async () => {
    while (slot.dirty) {
      slot.dirty = false
      const currentForce = slot.force
      slot.force = false
      slot.lastError = undefined
      const policy = resolveBotConcurrencyPolicyById(runtime, db, botId)
      if (!policy) {
        return
      }
      // Compute without allocating a revision first so no-op checks avoid extra SQLite writes.
      const preview = effectivePeerBotConcurrency(db, link.environment_id, policy, {
        withRevision: false
      })
      if (
        !preview ||
        !shouldSyncRemoteBotAllowance(
          db,
          link.environment_id,
          botId,
          preview.limit ?? null,
          currentForce
        )
      ) {
        continue
      }
      const effective = effectivePeerBotConcurrency(db, link.environment_id, policy, {
        withRevision: true
      })
      if (!effective) {
        continue
      }
      try {
        const answer = await callRemoteOwnedServer(runtime, link, {
          method: 'orchestration.workerList',
          params: { limit: 1 },
          timeoutMs: ALLOWANCE_SYNC_TIMEOUT_MS,
          whileLink: ['open'],
          botConcurrency: effective
        })
        recordPeerReportedBotOccupiedSlots(
          db,
          link.environment_id,
          botId,
          parsePeerBotOccupiedSlots(answer, botId),
          effective.revision ?? 0
        )
      } catch (error) {
        slot.lastError = error
      }
    }
  })().finally(() => {
    if (slots?.get(key) === slot) {
      slots.delete(key)
    }
  })
  slots.set(key, slot)
  await slot.running
  return slot.lastError ? { ok: false, error: slot.lastError } : { ok: true }
}

/**
 * Serialized best-effort refresh of paired servers' shared-quota allowance for `botId`. Sends
 * monotonic revisioned `peerRun.botConcurrency` headers whenever a paired server's allowance
 * changed (or when `force` is set on a Bot limit edit).
 */
export async function syncRemoteBotConcurrencyAllowances(
  runtime: RemoteOwnedRuntime,
  botId: string | null | undefined,
  options?: { excludeEnvironmentId?: string; force?: boolean }
): Promise<void> {
  if (!botId || !runtime.bots) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const policy = resolveBotConcurrencyPolicyById(runtime, db, botId)
  if (!policy) {
    return
  }
  const links = listOpenRemoteRunLinksByEnvironmentForBot(db, botId, options?.excludeEnvironmentId)
  if (links.length === 0) {
    return
  }
  const force = options?.force ?? false
  const shrinkFirst: RemoteRunLinkRow[] = []
  const rest: RemoteRunLinkRow[] = []
  for (const link of links) {
    const desired =
      effectivePeerBotConcurrency(db, link.environment_id, policy, { withRevision: false })
        ?.limit ?? null
    const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
    const isShrink =
      desired !== null &&
      (!granted.known ||
        granted.limit === null ||
        granted.limit > desired ||
        (granted.reportedOccupiedSlots !== null && granted.reportedOccupiedSlots > desired))
    if (isShrink) {
      shrinkFirst.push(link)
    } else {
      rest.push(link)
    }
  }
  // Shrink peers before expanding any other peer so the sum of peer allowances never exceeds limit.
  const shrinkResults = await Promise.all(
    shrinkFirst.map((link) => syncOnePeerAllowance(runtime, db, link, botId, { force }))
  )
  if (shrinkResults.some((result) => !result.ok)) {
    return
  }
  const freshPolicy = resolveBotConcurrencyPolicyById(runtime, db, botId)
  if (!freshPolicy) {
    return
  }
  for (const link of shrinkFirst) {
    const desired =
      effectivePeerBotConcurrency(db, link.environment_id, freshPolicy, { withRevision: false })
        ?.limit ?? null
    const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
    if (
      desired !== null &&
      granted.reportedOccupiedSlots !== null &&
      granted.reportedOccupiedSlots > desired
    ) {
      return
    }
  }
  await Promise.allSettled(
    rest.map((link) => syncOnePeerAllowance(runtime, db, link, botId, { force }))
  )
}

/**
 * Before admitting a new worker locally or on another paired server, synchronously shrinks any
 * other paired server whose currently granted allowance exceeds its post-start share. If a peer
 * holding excess allowance cannot be shrunk, fails closed with `bot_worker_limit_reached`.
 */
export async function shrinkOtherPeerAllowancesBeforeStart(
  runtime: RemoteOwnedRuntime,
  botId: string | null | undefined,
  options?: { excludeEnvironmentId?: string; pendingAdditionalSlots?: number }
): Promise<void> {
  if (!botId || !runtime.bots) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const policy = resolveBotConcurrencyPolicyById(runtime, db, botId)
  if (!policy || policy.limit === undefined) {
    return
  }
  const pendingAdditionalSlots = options?.pendingAdditionalSlots ?? 0
  const releaseExtraPending = acquirePendingLocalBotSlot(db, botId, pendingAdditionalSlots)
  try {
    const links = listOpenRemoteRunLinksByEnvironmentForBot(
      db,
      botId,
      options?.excludeEnvironmentId
    )
    if (links.length === 0) {
      return
    }
    const toShrink: RemoteRunLinkRow[] = []
    for (const link of links) {
      const desired = effectivePeerBotConcurrency(db, link.environment_id, policy, {
        withRevision: false
      })
      const desiredLimit = desired?.limit ?? null
      if (desiredLimit === null) {
        continue
      }
      const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
      if (
        !granted.known ||
        granted.limit === null ||
        granted.limit > desiredLimit ||
        (granted.reportedOccupiedSlots !== null && granted.reportedOccupiedSlots > desiredLimit)
      ) {
        toShrink.push(link)
      }
    }
    if (toShrink.length === 0) {
      return
    }
    await Promise.all(
      toShrink.map(async (link) => ({
        link,
        outcome: await syncOnePeerAllowance(runtime, db, link, botId, { force: false })
      }))
    )
    const freshPolicy = resolveBotConcurrencyPolicyById(runtime, db, botId)
    if (!freshPolicy || freshPolicy.limit === undefined) {
      return
    }
    const persistedOccupied = countOccupiedBotWorkerSlots(db, {
      botId: freshPolicy.botId,
      resolveLegacyBotId: freshPolicy.resolveLegacyBotId
    })
    const effectiveOccupied = persistedOccupied + getPendingLocalBotSlots(db, freshPolicy.botId)
    let unrevokedExtra = 0
    let hasUnknownAllowance = false
    const openLinks = listOpenRemoteRunLinksByEnvironmentForBot(
      db,
      botId,
      options?.excludeEnvironmentId
    )
    for (const link of openLinks) {
      const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
      const occupiedOutside = countOccupiedBotWorkerSlots(db, {
        botId: freshPolicy.botId,
        excludeEnvironmentId: link.environment_id,
        resolveLegacyBotId: freshPolicy.resolveLegacyBotId
      })
      const occupiedOnPeer = Math.max(0, persistedOccupied - occupiedOutside)
      if (!granted.known || granted.limit === null) {
        // Peer has an open link whose prior allowance is unlimited or unknown (e.g. post-restart)
        // and did not confirm the shrink: assume it may hold up to the Bot's full limit and fail
        // closed until confirmed.
        hasUnknownAllowance = !granted.known
        unrevokedExtra = freshPolicy.limit
        break
      }
      const peerCommitted =
        granted.reportedOccupiedSlots !== null
          ? Math.max(granted.limit, granted.reportedOccupiedSlots)
          : granted.limit
      unrevokedExtra += Math.max(0, peerCommitted - occupiedOnPeer)
    }
    if (
      hasUnknownAllowance ||
      (unrevokedExtra > 0 && effectiveOccupied + unrevokedExtra > freshPolicy.limit)
    ) {
      const label = freshPolicy.botLabel ? `"${freshPolicy.botLabel}"` : freshPolicy.botId
      const detail = hasUnknownAllowance
        ? 'an unconfirmed allowance after restart'
        : `${unrevokedExtra} unrevoked`
      throw new OrchestrationError(
        BOT_WORKER_LIMIT_REACHED_CODE,
        `Bot ${label} cannot admit another worker while another paired server still holds unrevoked worker allowance (${persistedOccupied}/${freshPolicy.limit} occupied, ${detail}). Wait for the paired server to sync or release workers. No effects were applied.`,
        {
          effectsApplied: false,
          botId: freshPolicy.botId,
          limit: freshPolicy.limit,
          occupiedSlots: persistedOccupied,
          nextSteps: [
            'Wait for the unreachable paired server to reconnect or close its run before starting another worker.'
          ]
        }
      )
    }
  } finally {
    releaseExtraPending()
  }
}
