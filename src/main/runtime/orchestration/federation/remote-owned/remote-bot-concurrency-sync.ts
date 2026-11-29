import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import {
  BOT_WORKER_LIMIT_REACHED_CODE,
  countOccupiedBotWorkerSlots
} from '../../db/worker-dispatch/bot-worker-concurrency'
import { OrchestrationError } from '../../orchestration-error'
import { callRemoteOwnedServer, type RemoteOwnedRuntime } from './remote-owned-calls'
import {
  effectiveGrantedRemoteBotAllowance,
  effectivePeerBotConcurrency,
  listOpenRemoteRunLinksByEnvironmentForBot,
  resolveBotConcurrencyPolicyById,
  shouldSyncRemoteBotAllowance
} from './remote-bot-concurrency'

const ALLOWANCE_SYNC_TIMEOUT_MS = 5_000

type SyncSlot = {
  running: Promise<void>
  dirty: boolean
  force: boolean
  pendingAdditionalSlots: number
  lastError: unknown
}

const syncSlotsByDb = new WeakMap<OrchestrationDb, Map<string, SyncSlot>>()

function syncSlotKey(environmentId: string, botId: string): string {
  return `${environmentId}\n${botId}`
}

function desiredAllowanceForPeer(
  db: OrchestrationDb,
  environmentId: string,
  policy: NonNullable<ReturnType<typeof resolveBotConcurrencyPolicyById>>,
  pendingAdditionalSlots: number
) {
  const effective = effectivePeerBotConcurrency(db, environmentId, policy, { withRevision: true })
  if (!effective || effective.limit === null || effective.limit === undefined) {
    return effective
  }
  if (pendingAdditionalSlots <= 0) {
    return effective
  }
  return {
    ...effective,
    limit: Math.max(0, effective.limit - pendingAdditionalSlots)
  }
}

async function syncOnePeerAllowance(
  runtime: RemoteOwnedRuntime,
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  botId: string,
  options: { force: boolean; pendingAdditionalSlots: number }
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
    existing.pendingAdditionalSlots = Math.max(
      existing.pendingAdditionalSlots,
      options.pendingAdditionalSlots
    )
    await existing.running
    return existing.lastError ? { ok: false, error: existing.lastError } : { ok: true }
  }
  const slot: SyncSlot = {
    running: Promise.resolve(),
    dirty: true,
    force: options.force,
    pendingAdditionalSlots: options.pendingAdditionalSlots,
    lastError: undefined
  }
  slot.running = (async () => {
    while (slot.dirty) {
      slot.dirty = false
      const currentForce = slot.force
      const currentPending = slot.pendingAdditionalSlots
      slot.force = false
      slot.pendingAdditionalSlots = 0
      slot.lastError = undefined
      const policy = resolveBotConcurrencyPolicyById(runtime, db, botId)
      if (!policy) {
        return
      }
      const effective = desiredAllowanceForPeer(db, link.environment_id, policy, currentPending)
      if (
        !effective ||
        !shouldSyncRemoteBotAllowance(
          db,
          link.environment_id,
          botId,
          effective.limit ?? null,
          currentForce
        )
      ) {
        continue
      }
      try {
        await callRemoteOwnedServer(runtime, link, {
          method: 'orchestration.workerList',
          params: { limit: 1 },
          timeoutMs: ALLOWANCE_SYNC_TIMEOUT_MS,
          whileLink: ['open'],
          botConcurrency: effective
        })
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
    const desired = desiredAllowanceForPeer(db, link.environment_id, policy, 0)?.limit ?? null
    const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
    const isShrink =
      desired !== null &&
      (!granted.known || granted.limit === null || granted.limit > desired)
    if (isShrink) {
      shrinkFirst.push(link)
    } else {
      rest.push(link)
    }
  }
  // Shrink peers before expanding any other peer so the sum of peer allowances never exceeds limit.
  const shrinkResults = await Promise.all(
    shrinkFirst.map((link) =>
      syncOnePeerAllowance(runtime, db, link, botId, { force, pendingAdditionalSlots: 0 })
    )
  )
  if (shrinkResults.some((result) => !result.ok)) {
    return
  }
  await Promise.allSettled(
    rest.map((link) =>
      syncOnePeerAllowance(runtime, db, link, botId, { force, pendingAdditionalSlots: 0 })
    )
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
  const links = listOpenRemoteRunLinksByEnvironmentForBot(db, botId, options?.excludeEnvironmentId)
  if (links.length === 0) {
    return
  }
  const toShrink: RemoteRunLinkRow[] = []
  for (const link of links) {
    const desired = desiredAllowanceForPeer(db, link.environment_id, policy, pendingAdditionalSlots)
    const desiredLimit = desired?.limit ?? null
    if (desiredLimit === null) {
      continue
    }
    const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
    if (!granted.known || granted.limit === null || granted.limit > desiredLimit) {
      toShrink.push(link)
    }
  }
  if (toShrink.length === 0) {
    return
  }
  const results = await Promise.all(
    toShrink.map(async (link) => ({
      link,
      outcome: await syncOnePeerAllowance(runtime, db, link, botId, {
        force: false,
        pendingAdditionalSlots
      })
    }))
  )
  const freshPolicy = resolveBotConcurrencyPolicyById(runtime, db, botId)
  if (!freshPolicy || freshPolicy.limit === undefined) {
    return
  }
  const totalOccupied =
    countOccupiedBotWorkerSlots(db, {
      botId: freshPolicy.botId,
      resolveLegacyBotId: freshPolicy.resolveLegacyBotId
    }) + pendingAdditionalSlots
  let unrevokedExtra = 0
  for (const { link, outcome } of results) {
    if (outcome.ok) {
      continue
    }
    const granted = effectiveGrantedRemoteBotAllowance(db, link.environment_id, botId)
    const occupiedOutside = countOccupiedBotWorkerSlots(db, {
      botId: freshPolicy.botId,
      excludeEnvironmentId: link.environment_id,
      resolveLegacyBotId: freshPolicy.resolveLegacyBotId
    })
    const occupiedOnPeer = Math.max(0, totalOccupied - pendingAdditionalSlots - occupiedOutside)
    if (granted.known && granted.limit === null) {
      unrevokedExtra = freshPolicy.limit
      break
    }
    if (granted.known && granted.limit !== null) {
      unrevokedExtra += Math.max(0, granted.limit - occupiedOnPeer)
    } else if (!granted.known) {
      // Peer has an open link whose prior allowance is unknown (e.g. post-restart) and did not
      // confirm the shrink: fail closed if the Bot has any finite limit.
      unrevokedExtra += 1
    }
  }
  if (unrevokedExtra > 0 && totalOccupied + unrevokedExtra > freshPolicy.limit) {
    const label = freshPolicy.botLabel ? `"${freshPolicy.botLabel}"` : freshPolicy.botId
    throw new OrchestrationError(
      BOT_WORKER_LIMIT_REACHED_CODE,
      `Bot ${label} cannot admit another worker while another paired server still holds unrevoked worker allowance (${totalOccupied}/${freshPolicy.limit} occupied, ${unrevokedExtra} unrevoked). Wait for the paired server to sync or release workers. No effects were applied.`,
      {
        effectsApplied: false,
        botId: freshPolicy.botId,
        limit: freshPolicy.limit,
        occupiedSlots: totalOccupied,
        nextSteps: [
          'Wait for the unreachable paired server to reconnect or close its run before starting another worker.'
        ]
      }
    )
  }
}
