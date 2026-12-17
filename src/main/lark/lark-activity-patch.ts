// Live activity PATCH throttling, trailing-edge flush timer lifecycle, and pending-card step sync.
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type { ActiveTurnSlot } from '../local-connectors/turn-ui'
import { buildStatusCard, type LarkCard2, type LarkCardStep } from './lark-progress-cards'
import type { LarkStateStore } from './lark-state-store'
import {
  buildLarkTurnSteps,
  describeLarkTurnStepCount,
  recordLarkTurnActivity,
  type LarkTurnActivityState
} from './lark-turn-progress'

export function clearTrailingPatchTimer(turn: LarkTurnActivityState): void {
  if (turn.trailingPatchTimer) {
    clearTimeout(turn.trailingPatchTimer)
    turn.trailingPatchTimer = undefined
  }
}

export function clearTurnsTimers(
  turns: Map<string, LarkTurnActivityState[]>,
  prefix?: string
): void {
  for (const [key, queue] of turns) {
    if (prefix && !key.startsWith(prefix)) {
      continue
    }
    for (const turn of queue) {
      clearTrailingPatchTimer(turn)
    }
  }
}

function stepsEqual(a: readonly LarkCardStep[] | undefined, b: readonly LarkCardStep[]): boolean {
  return (
    (a?.length ?? 0) === b.length &&
    b.every((step, idx) => a?.[idx]?.title === step.title && a[idx]?.status === step.status)
  )
}

/** Updates persisted progress steps on a pending status card if it has not yet been patched into an answer. */
export function syncPendingStatusCardSteps(
  stateStore: Pick<LarkStateStore, 'getPendingStatusCard' | 'upsertPendingStatusCard'>,
  appId: string,
  messageId: string,
  steps: readonly LarkCardStep[],
  stepCount?: number,
  stepCountCapped?: boolean
): void {
  const existing = stateStore.getPendingStatusCard(appId, messageId)
  const persistedCount =
    stepCount !== undefined && (stepCount > steps.length || stepCountCapped) ? stepCount : undefined
  const persistedCapped = stepCountCapped ? true : undefined
  if (
    !existing ||
    existing.patchedAnswerDeliveryId ||
    (stepsEqual(existing.steps, steps) &&
      existing.stepCount === persistedCount &&
      existing.stepCountCapped === persistedCapped)
  ) {
    return
  }
  const { steps: _s, stepCount: _c, stepCountCapped: _cap, ...base } = existing
  stateStore.upsertPendingStatusCard({
    ...base,
    ...(steps.length > 0 ? { steps: steps.map((step) => ({ ...step })) } : {}),
    ...(persistedCount !== undefined ? { stepCount: persistedCount } : {}),
    ...(persistedCapped ? { stepCountCapped: true } : {})
  })
}

function buildLiveActivityCard(
  turn: LarkTurnActivityState,
  externalId: string,
  statusText?: string
): LarkCard2 {
  const liveSteps = buildLarkTurnSteps(turn, { done: false })
  const { totalSteps, capped } = describeLarkTurnStepCount(turn, liveSteps)
  return buildStatusCard({
    statusText: statusText ?? turn.currentActivity ?? 'Working…',
    steps: liveSteps,
    totalSteps,
    ...(capped ? { totalStepsCapped: true } : {}),
    canStop: true,
    stopValue: { action: 'stop', externalId }
  })
}

/** Records activity, syncs persisted steps, and returns a status card to PATCH if past throttle. */
export function buildPatchedActivityCard(params: {
  turn: LarkTurnActivityState & { appId: string; statusMessageId?: string; lastPatchedAt: number }
  event: { text?: string; steps?: readonly ConnectorTurnActivityStep[] }
  externalId: string
  stateStore: Pick<LarkStateStore, 'getPendingStatusCard' | 'upsertPendingStatusCard'>
  now: number
  patchThrottleMs: number
  canPatch: boolean
}): LarkCard2 | null {
  const { turn, event, externalId, stateStore, now, patchThrottleMs, canPatch } = params
  recordLarkTurnActivity(turn, event)
  if (!turn.statusMessageId) {
    return null
  }
  const doneSteps = buildLarkTurnSteps(turn, { done: true })
  const { totalSteps, capped } = describeLarkTurnStepCount(turn, doneSteps)
  syncPendingStatusCardSteps(
    stateStore,
    turn.appId,
    turn.statusMessageId,
    doneSteps,
    totalSteps,
    capped
  )
  if (!canPatch || now - turn.lastPatchedAt < patchThrottleMs) {
    return null
  }
  turn.lastPatchedAt = now
  return buildLiveActivityCard(turn, externalId, event.text)
}

/** Patches immediately past throttle, or schedules one trailing flush at window end (no timer leak). */
export async function dispatchLarkActivityPatch<
  TMeta extends LarkTurnActivityState,
  TClient
>(params: {
  turns: Map<string, ActiveTurnSlot<TMeta, string>[]>
  externalId: string
  event: { text?: string; steps?: readonly ConnectorTurnActivityStep[]; turnId?: number }
  stateStore: Pick<LarkStateStore, 'getPendingStatusCard' | 'upsertPendingStatusCard'>
  now: () => number
  patchThrottleMs: number
  getClient: (appId: string) => TClient | null
  isWatching: () => boolean
  patchCard: (client: TClient, appId: string, messageId: string, card: LarkCard2) => Promise<void>
}): Promise<void> {
  const { turns, externalId, event, stateStore, now, patchThrottleMs, getClient, patchCard } =
    params
  const slot = turns.get(externalId)?.at(-1)
  if (!slot) {
    return
  }
  slot.turnId ??= event.turnId
  const client = getClient(slot.accountId)
  const nowMs = now()
  const turn = slot.meta
  recordLarkTurnActivity(turn, event)
  if (!slot.statusRef) {
    return
  }
  const doneSteps = buildLarkTurnSteps(turn, { done: true })
  const { totalSteps, capped } = describeLarkTurnStepCount(turn, doneSteps)
  syncPendingStatusCardSteps(
    stateStore,
    slot.accountId,
    slot.statusRef,
    doneSteps,
    totalSteps,
    capped
  )
  if (client && nowMs - slot.lastUpdatedAt >= patchThrottleMs) {
    slot.lastUpdatedAt = nowMs
    clearTrailingPatchTimer(turn)
    await patchCard(
      client,
      slot.accountId,
      slot.statusRef,
      buildLiveActivityCard(turn, externalId, event.text)
    )
    return
  }
  if (!client || turn.trailingPatchTimer) {
    return
  }
  const delayMs = Math.max(1, patchThrottleMs - Math.max(0, nowMs - slot.lastUpdatedAt))
  const timer = setTimeout(() => {
    turn.trailingPatchTimer = undefined
    const liveClient = getClient(slot.accountId)
    if (
      !liveClient ||
      !slot.statusRef ||
      !params.isWatching() ||
      !(turns.get(externalId)?.includes(slot) ?? false)
    ) {
      return
    }
    slot.lastUpdatedAt = now()
    void patchCard(
      liveClient,
      slot.accountId,
      slot.statusRef,
      buildLiveActivityCard(turn, externalId)
    )
  }, delayMs)
  timer.unref?.()
  turn.trailingPatchTimer = timer
}
