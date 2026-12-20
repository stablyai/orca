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

export const INITIAL_STATUS_KEY = `${LARK_WORKING_STATUS_TEXT}\0`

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
  patchCard: (
    client: TClient,
    appId: string,
    messageId: string,
    card: LarkCard2
  ) => Promise<boolean>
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
  const sendPatch = async (
    liveClient: TClient,
    render: { statusText: string; key: string }
  ): Promise<void> => {
    const messageId = slot.statusRef
    if (!messageId) {
      return
    }
    slot.lastUpdatedAt = now()
    const sent = await patchCard(
      liveClient,
      slot.accountId,
      messageId,
      buildLiveActivityCard(turn, externalId, render.statusText, slot.turnId)
    )
    if (sent && slot.statusRef === messageId) {
      turn.lastPatchedKey = render.key
    }
  }
  const next = liveActivityRenderState(turn)
  if (turn.lastPatchedKey !== undefined && next.key === turn.lastPatchedKey) {
    clearTrailingPatchTimer(turn)
    return
  }
  if (client && nowMs - slot.lastUpdatedAt >= patchThrottleMs) {
    clearTrailingPatchTimer(turn)
    await sendPatch(client, next)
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
    if (turn.lastPatchedKey !== undefined && latest.key === turn.lastPatchedKey) {
      return
    }
    void sendPatch(liveClient, latest)
  }, delayMs)
  timer.unref?.()
  turn.trailingPatchTimer = timer
}
