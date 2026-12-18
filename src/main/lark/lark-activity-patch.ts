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

function stepsEqual(a: readonly LarkCardStep[] | undefined, b: readonly LarkCardStep[]): boolean {
  return (
    (a?.length ?? 0) === b.length &&
    b.every((step, idx) => a?.[idx]?.title === step.title && a[idx]?.status === step.status)
  )
}

/** Updates persisted progress steps on a pending status card if it has not yet been patched into an answer. */
function syncPendingStatusCardSteps(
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
  statusText?: string,
  turnId?: number
): LarkCard2 {
  const liveSteps = buildLarkTurnSteps(turn, { done: false })
  const { totalSteps, capped } = describeLarkTurnStepCount(turn, liveSteps)
  return buildStatusCard({
    statusText: statusText ?? turn.currentActivity ?? 'Working…',
    steps: liveSteps,
    totalSteps,
    ...(capped ? { totalStepsCapped: true } : {}),
    canStop: true,
    stopValue: {
      action: 'stop',
      externalId,
      ...(turnId !== undefined ? { turnId: String(turnId) } : {})
    }
  })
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
  isCardStreaming?: (appId: string, messageId: string) => boolean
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
  if (params.isCardStreaming?.(slot.accountId, slot.statusRef) === true) {
    clearTrailingPatchTimer(turn)
    return
  }
  if (client && nowMs - slot.lastUpdatedAt >= patchThrottleMs) {
    slot.lastUpdatedAt = nowMs
    clearTrailingPatchTimer(turn)
    await patchCard(
      client,
      slot.accountId,
      slot.statusRef,
      buildLiveActivityCard(turn, externalId, event.text, slot.turnId)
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
      !(turns.get(externalId)?.includes(slot) ?? false) ||
      params.isCardStreaming?.(slot.accountId, slot.statusRef) === true
    ) {
      return
    }
    slot.lastUpdatedAt = now()
    void patchCard(
      liveClient,
      slot.accountId,
      slot.statusRef,
      buildLiveActivityCard(turn, externalId, undefined, slot.turnId)
    )
  }, delayMs)
  timer.unref?.()
  turn.trailingPatchTimer = timer
}
