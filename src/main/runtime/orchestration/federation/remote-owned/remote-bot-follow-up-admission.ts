import { randomUUID } from 'node:crypto'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  getRemoteDispatch,
  isRemoteDispatchActive
} from '../../db/remote-owned/remote-dispatch-records'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import {
  beginRemoteFollowUpHoldAttempt,
  confirmRemoteFollowUpHold,
  deleteReservedRemoteFollowUpHold,
  deleteReservedRemoteFollowUpHoldIfUnchanged,
  finishRemoteFollowUpHoldAttempt,
  listReconcilableRemoteFollowUpHolds,
  reserveRemoteFollowUpHold
} from '../../db/remote-owned/remote-follow-up-holds'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import {
  assertBotWorkerConcurrencyLimit,
  BOT_WORKER_LIMIT_REACHED_CODE,
  type BotWorkerConcurrencyPolicy
} from '../../db/worker-dispatch/bot-worker-concurrency'
import { OrchestrationError } from '../../orchestration-error'
import {
  answeredWorktreeId,
  failedBeforeSending,
  serverNeverAnswered
} from './remote-owned-answers'
import {
  callRemoteOwnedServer,
  remoteForwardRequestId,
  type RemoteOwnedRuntime
} from './remote-owned-calls'
import {
  acquirePendingLocalBotSlot,
  resolveRemoteDispatchBotPolicy
} from './remote-bot-concurrency'
import {
  shrinkOtherPeerAllowancesBeforeStart,
  syncRemoteBotConcurrencyAllowances
} from './remote-bot-concurrency-sync'

const RECONCILE_TIMEOUT_MS = 5_000

const inFlightHoldShrinks = new Map<string, Promise<void>>()

async function ensureHoldPeerAllowanceShrunk(
  runtime: RemoteOwnedRuntime,
  holdId: string,
  botId: string,
  excludeEnvironmentId: string
): Promise<void> {
  let pending = inFlightHoldShrinks.get(holdId)
  if (!pending) {
    pending = shrinkOtherPeerAllowancesBeforeStart(runtime, botId, {
      excludeEnvironmentId
    }).finally(() => {
      if (inFlightHoldShrinks.get(holdId) === pending) {
        inFlightHoldShrinks.delete(holdId)
      }
    })
    inFlightHoldShrinks.set(holdId, pending)
  }
  await pending
}

type RemoteRequestProbe = {
  state: 'completed' | 'pending' | 'absent'
  receipt?: unknown
}

function isBotWorkerLimitError(error: unknown): boolean {
  return error instanceof OrchestrationError && error.code === BOT_WORKER_LIMIT_REACHED_CODE
}

function stringField(value: unknown, field: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const candidate = Reflect.get(value, field)
  return typeof candidate === 'string' && candidate !== '' ? candidate : undefined
}

async function probeRemoteMutationRequest(
  runtime: RemoteOwnedRuntime,
  link: RemoteRunLinkRow,
  requestKey: string
): Promise<RemoteRequestProbe | undefined> {
  try {
    const answer = await callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.requestShow',
      params: { request: requestKey },
      timeoutMs: RECONCILE_TIMEOUT_MS,
      whileLink: ['open']
    })
    const state = stringField(answer, 'state')
    if (state !== 'completed' && state !== 'pending' && state !== 'absent') {
      return undefined
    }
    const receipt =
      answer && typeof answer === 'object' ? Reflect.get(answer, 'receipt') : undefined
    return { state, receipt }
  } catch {
    return undefined
  }
}

/**
 * Reconciles durable `'reserved'` remote follow-up holds that are no longer in flight (from an
 * earlier lost answer or process restart) by querying the paired server's `orchestration.requestShow`.
 * Unreachable or `'pending'` holds stay reserved fail-closed until resolved or the link closes.
 */
export async function reconcileUnknownRemoteFollowUpHolds(
  runtime: RemoteOwnedRuntime,
  botId: string | null | undefined
): Promise<number> {
  if (!botId) {
    return 0
  }
  const db = runtime.getOrchestrationDb()
  const holds = listReconcilableRemoteFollowUpHolds(db, botId)
  if (holds.length === 0) {
    return 0
  }
  let resolved = 0
  for (const hold of holds) {
    const link = getOpenRemoteRunLink(db, hold.conversation_id)
    if (!link) {
      deleteReservedRemoteFollowUpHold(db, hold.hold_id)
      resolved += 1
      continue
    }
    if (!hold.request_key) {
      continue
    }
    const probe = await probeRemoteMutationRequest(runtime, link, hold.request_key)
    if (!probe || probe.state === 'pending') {
      continue
    }
    if (probe.state === 'absent') {
      if (deleteReservedRemoteFollowUpHoldIfUnchanged(db, hold.hold_id, hold.attempt_generation)) {
        resolved += 1
      }
      continue
    }
    const dispatchId = stringField(probe.receipt, 'dispatchId')
    const taskId = stringField(probe.receipt, 'taskId')
    runLifecycleWriteTransaction(db.db, 'reconcile_remote_follow_up_hold', () => {
      const open = getOpenRemoteRunLink(db, hold.conversation_id)
      if (open && dispatchId && taskId) {
        adoptRemoteAttempt(db, open, {
          taskId,
          dispatchId,
          worktreeId: answeredWorktreeId(probe.receipt),
          earlierDispatchId: hold.target_dispatch_id,
          replacesEarlierDispatch: true
        })
      }
      confirmRemoteFollowUpHold(db, hold.hold_id, {
        resolvedDispatchId: dispatchId ?? null,
        keepTombstone: true
      })
    })
    resolved += 1
  }
  return resolved
}

export function confirmFollowUpHoldInTx(
  db: OrchestrationDb,
  holdId: string | undefined,
  answer: unknown,
  keepTombstone: boolean
): void {
  if (!holdId) {
    return
  }
  confirmRemoteFollowUpHold(db, holdId, {
    resolvedDispatchId: stringField(answer, 'dispatchId') ?? null,
    keepTombstone
  })
}

export type PreparedLocalBotSlot = {
  botId: string
  releasePendingSlot: () => void
}

/**
 * Reconciles unknown remote follow-up holds, reserves an in-process pending local slot so
 * concurrent starts/syncs do not widen peer allowances, and synchronously shrinks paired servers'
 * shared-quota allowances before inserting a local Dispatch for a limited Bot.
 */
export async function prepareLocalBotSlotForDispatch(
  runtime: RemoteOwnedRuntime,
  db: OrchestrationDb,
  resolvePolicy: () => BotWorkerConcurrencyPolicy | undefined
): Promise<PreparedLocalBotSlot | undefined> {
  const initialPolicy = resolvePolicy()
  if (!initialPolicy || initialPolicy.limit === undefined) {
    return undefined
  }
  await reconcileUnknownRemoteFollowUpHolds(runtime, initialPolicy.botId)
  const policy = resolvePolicy()
  if (!policy || policy.limit === undefined) {
    return undefined
  }
  const releasePendingSlot = acquirePendingLocalBotSlot(db, policy.botId)
  try {
    await shrinkOtherPeerAllowancesBeforeStart(runtime, policy.botId)
  } catch (error) {
    releasePendingSlot()
    void syncRemoteBotConcurrencyAllowances(runtime, policy.botId).catch(() => undefined)
    throw error
  }
  return { botId: policy.botId, releasePendingSlot }
}

/**
 * Enforces the coordinating Bot's concurrency limit around a forwarded remote `orchestration.send`
 * follow-up with durable SQLite slot holds:
 * - Same-key retries reuse an existing hold or replay a confirmed tombstone without double-counting.
 * - Explicit rejections or unsent requests release the hold immediately.
 * - Lost answers (timeouts/disconnects) keep the hold persisted across restarts until reconciled.
 */
export async function withRemoteFollowUpSlotHold<T>(
  runtime: RemoteOwnedRuntime,
  link: RemoteRunLinkRow,
  method: string,
  dispatchId: string | undefined,
  requestKey: string | undefined,
  run: (ctx: {
    requestKey: string | undefined
    confirmInTx: (db: OrchestrationDb, answer: unknown) => void
  }) => Promise<T>
): Promise<T> {
  if (method !== 'orchestration.send' || !dispatchId) {
    return await run({ requestKey, confirmInTx: () => undefined })
  }
  const db = runtime.getOrchestrationDb()
  const record = getRemoteDispatch(db, dispatchId)
  if (!record || isRemoteDispatchActive(record)) {
    return await run({ requestKey, confirmInTx: () => undefined })
  }
  const resolvePolicy = () => resolveRemoteDispatchBotPolicy(runtime, db, record)
  let policy = resolvePolicy()
  if (!policy) {
    return await run({ requestKey, confirmInTx: () => undefined })
  }
  const hasCallerKey = requestKey !== undefined
  // Always assign a reconcilable request key (even if the Bot currently has no limit) so a
  // timed-out hold can be probed and released if a limit is configured later.
  const effectiveRequestKey =
    requestKey ?? remoteForwardRequestId('follow-up-internal', randomUUID())
  const reserve = (activePolicy: NonNullable<typeof policy>) =>
    reserveRemoteFollowUpHold(db, {
      conversationId: link.conversation_id,
      runId: link.run_id,
      environmentId: link.environment_id,
      targetDispatchId: dispatchId,
      botId: activePolicy.botId,
      requestKey: effectiveRequestKey ?? null,
      resolveLegacyBotId: activePolicy.resolveLegacyBotId,
      assertCapacity: ({ excludeRemoteDispatchId }) =>
        assertBotWorkerConcurrencyLimit(db, activePolicy, { excludeRemoteDispatchId })
    })

  let reservation: ReturnType<typeof reserve>
  try {
    reservation = reserve(policy)
  } catch (error) {
    if (!isBotWorkerLimitError(error)) {
      throw error
    }
    if (hasCallerKey && effectiveRequestKey) {
      const probe = await probeRemoteMutationRequest(runtime, link, effectiveRequestKey)
      if (probe && (probe.state === 'completed' || probe.state === 'pending')) {
        return await run({ requestKey: effectiveRequestKey, confirmInTx: () => undefined })
      }
    }
    const resolved = await reconcileUnknownRemoteFollowUpHolds(runtime, policy.botId)
    if (resolved === 0) {
      throw error
    }
    const refreshedPolicy = resolvePolicy()
    if (!refreshedPolicy) {
      return await run({ requestKey: effectiveRequestKey, confirmInTx: () => undefined })
    }
    policy = refreshedPolicy
    reservation = reserve(policy)
  }

  if (reservation.kind === 'replay') {
    return await run({ requestKey: effectiveRequestKey, confirmInTx: () => undefined })
  }

  const holdId = reservation.hold.hold_id
  let confirmed = false
  let outcome: 'confirmed' | 'definite_no_effect' | 'ambiguous' = 'ambiguous'
  beginRemoteFollowUpHoldAttempt(holdId, { isNewReservation: reservation.kind === 'reserved' })
  try {
    try {
      await ensureHoldPeerAllowanceShrunk(runtime, holdId, policy.botId, link.environment_id)
    } catch (shrinkError) {
      outcome = 'definite_no_effect'
      throw shrinkError
    }
    const result = await run({
      requestKey: effectiveRequestKey,
      confirmInTx: (txDb, answer) => {
        confirmFollowUpHoldInTx(txDb, holdId, answer, hasCallerKey)
        confirmed = true
        outcome = 'confirmed'
      }
    })
    if (!confirmed) {
      // Answer named no new Dispatch (e.g. a non-starting send): confirm so the hold releases.
      confirmRemoteFollowUpHold(db, holdId, {
        resolvedDispatchId: null,
        keepTombstone: hasCallerKey
      })
      confirmed = true
      outcome = 'confirmed'
    }
    return result
  } catch (error) {
    if (!confirmed) {
      outcome =
        failedBeforeSending(error) || !serverNeverAnswered(error)
          ? 'definite_no_effect'
          : 'ambiguous'
    }
    throw error
  } finally {
    finishRemoteFollowUpHoldAttempt(db, holdId, outcome)
    void syncRemoteBotConcurrencyAllowances(runtime, policy.botId, {
      excludeEnvironmentId: link.environment_id
    }).catch(() => undefined)
  }
}
