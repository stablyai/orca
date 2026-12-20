// Live activity PATCH throttling, no-op patch skipping, and trailing-edge flush timer lifecycle.
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type { ActiveTurnSlot } from '../local-connectors/turn-ui'
import {
  LARK_WORKING_STATUS_TEXT,
  buildStatusCard,
  formatPlanStepsMarkdown,
  type LarkCard2
} from './lark-progress-cards'
import { recordLarkTurnActivity, type LarkTurnActivityState } from './lark-turn-progress'

const INITIAL_STATUS_KEY = `${LARK_WORKING_STATUS_TEXT}\0`

export function clearTrailingPatchTimer(turn: LarkTurnActivityState): void {
  if (turn.trailingPatchTimer) {
    clearTimeout(turn.trailingPatchTimer)
    turn.trailingPatchTimer = undefined
  }
}

function liveActivityRenderState(turn: LarkTurnActivityState): { statusText: string; key: string } {
  const statusText = turn.currentActivity || LARK_WORKING_STATUS_TEXT
  const planMarkdown = turn.planSteps?.length ? formatPlanStepsMarkdown(turn.planSteps) : ''
  return { statusText, key: `${statusText}\0${planMarkdown}` }
}

function buildLiveActivityCard(
  turn: LarkTurnActivityState,
  externalId: string,
  statusText: string,
  turnId?: number
): LarkCard2 {
  return buildStatusCard({
    statusText,
    steps: turn.planSteps,
    canStop: true,
    stopValue: {
      action: 'stop',
      externalId,
      ...(turnId !== undefined ? { turnId: String(turnId) } : {})
    }
  })
}

/** Patches immediately past throttle, skips unchanged renders, or schedules one trailing flush at window end. */
export async function dispatchLarkActivityPatch<
  TMeta extends LarkTurnActivityState,
  TClient
>(params: {
  turns: Map<string, ActiveTurnSlot<TMeta, string>[]>
  externalId: string
  event: { text?: string; steps?: readonly ConnectorTurnActivityStep[]; turnId?: number }
  now: () => number
  patchThrottleMs: number
  getClient: (appId: string) => TClient | null
  isWatching: () => boolean
  patchCard: (client: TClient, appId: string, messageId: string, card: LarkCard2) => Promise<void>
}): Promise<void> {
  const { turns, externalId, event, now, patchThrottleMs, getClient, patchCard } = params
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
  const next = liveActivityRenderState(turn)
  if (next.key === (turn.lastPatchedKey ?? INITIAL_STATUS_KEY)) {
    clearTrailingPatchTimer(turn)
    return
  }
  if (client && nowMs - slot.lastUpdatedAt >= patchThrottleMs) {
    slot.lastUpdatedAt = nowMs
    turn.lastPatchedKey = next.key
    clearTrailingPatchTimer(turn)
    await patchCard(
      client,
      slot.accountId,
      slot.statusRef,
      buildLiveActivityCard(turn, externalId, next.statusText, slot.turnId)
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
    const latest = liveActivityRenderState(turn)
    if (latest.key === (turn.lastPatchedKey ?? INITIAL_STATUS_KEY)) {
      return
    }
    slot.lastUpdatedAt = now()
    turn.lastPatchedKey = latest.key
    void patchCard(
      liveClient,
      slot.accountId,
      slot.statusRef,
      buildLiveActivityCard(turn, externalId, latest.statusText, slot.turnId)
    )
  }, delayMs)
  timer.unref?.()
  turn.trailingPatchTimer = timer
}
