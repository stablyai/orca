// Live activity PATCH throttling, no-op patch skipping, and trailing-edge flush timer lifecycle.
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ActiveTurnSlot } from '../local-connectors/turn-ui'
import { noteLarkTurn } from './lark-own-answers'
import {
  LARK_WORKING_STATUS_TEXT,
  buildStatusCard,
  formatPlanStepsMarkdown,
  type LarkCard2
} from './lark-progress-cards'
import type { LarkLivePatchOutcome } from './lark-status-card-patch'
import type { LarkTurnUi } from './lark-status-cards'
import { recordLarkTurnActivity, type LarkTurnActivityState } from './lark-turn-progress'

export const INITIAL_STATUS_KEY = `${LARK_WORKING_STATUS_TEXT}\0`
const MAX_FAILED_PATCH_RETRIES = 2

export function clearTrailingPatchTimer(turn: LarkTurnActivityState): void {
  if (turn.trailingPatchTimer) {
    clearTimeout(turn.trailingPatchTimer)
    turn.trailingPatchTimer = undefined
  }
}

/** Follows a turn's start and end. A question shows a held card without waiting for it, so an answer
 *  arriving meanwhile still finds the question registered. */
export function trackLarkTurn(turnUi: LarkTurnUi, event: ConversationEvent): void {
  const { externalId } = event.conversation
  if (event.kind === 'turn-started') {
    turnUi.bindTurnId(externalId, event.at, event.deliveryId)
    noteLarkTurn(externalId, event, turnUi.turns.get(externalId))
  } else if (event.kind === 'prompt' && !event.answered) {
    void turnUi.show(externalId)
  } else if (event.kind === 'unlinked') {
    turnUi.turns.get(externalId)?.forEach((s) => clearTrailingPatchTimer(s.meta))
  }
}

export function liveActivityRenderState(turn: LarkTurnActivityState): {
  statusText: string
  key: string
} {
  const statusText = turn.currentActivity || LARK_WORKING_STATUS_TEXT
  const planMarkdown = turn.planSteps?.length ? formatPlanStepsMarkdown(turn.planSteps) : ''
  return { statusText, key: `${statusText}\0${planMarkdown}` }
}

export function buildLiveActivityCard(
  turn: LarkTurnActivityState,
  externalId: string,
  statusText: string,
  turnId?: number
): LarkCard2 {
  return buildStatusCard({
    statusText,
    isCommand: turn.currentIsCommand,
    steps: turn.planSteps,
    canStop: true,
    stopValue: {
      action: 'stop',
      externalId,
      ...(turnId !== undefined ? { turnId: String(turnId) } : {})
    }
  })
}

function effectiveRenderKey(turn: LarkTurnActivityState, messageId: string): string | undefined {
  return turn.pendingPatch?.messageId === messageId ? turn.pendingPatch.key : turn.lastPatchedKey
}

/** Patches immediately past throttle, skips unchanged renders, or schedules one trailing flush at window end. */
export async function dispatchLarkActivityPatch<
  TMeta extends LarkTurnActivityState,
  TClient
>(params: {
  turns: Map<string, ActiveTurnSlot<TMeta, string>[]>
  externalId: string
  event: {
    text?: string
    command?: true
    steps?: readonly ConnectorTurnActivityStep[]
    turnId?: number
  }
  now: () => number
  patchThrottleMs: number
  getClient: (appId: string) => TClient | null
  isWatching: () => boolean
  patchCard: (
    client: TClient,
    appId: string,
    messageId: string,
    card: LarkCard2
  ) => Promise<LarkLivePatchOutcome>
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
  const scheduleTrailing = (minDelayMs = 1): void => {
    if (!getClient(slot.accountId) || turn.trailingPatchTimer) {
      return
    }
    const delayMs = Math.max(
      1,
      minDelayMs,
      patchThrottleMs - Math.max(0, now() - slot.lastUpdatedAt)
    )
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
      const currentKey = effectiveRenderKey(turn, slot.statusRef)
      if (currentKey !== undefined && latest.key === currentKey) {
        return
      }
      void sendPatch(liveClient, latest)
    }, delayMs)
    timer.unref?.()
    turn.trailingPatchTimer = timer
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
    const prevCount = turn.pendingPatch?.messageId === messageId ? turn.pendingPatch.count : 0
    turn.pendingPatch = { messageId, key: render.key, count: prevCount + 1 }
    let outcome: LarkLivePatchOutcome = 'skipped'
    try {
      outcome = await patchCard(
        liveClient,
        slot.accountId,
        messageId,
        buildLiveActivityCard(turn, externalId, render.statusText, slot.turnId)
      )
    } finally {
      if (turn.pendingPatch?.messageId === messageId) {
        if (turn.pendingPatch.count <= 1) {
          turn.pendingPatch = undefined
        } else {
          turn.pendingPatch.count -= 1
        }
      }
    }
    if (slot.statusRef !== messageId) {
      return
    }
    if (outcome === 'sent') {
      turn.lastPatchedKey = render.key
      turn.failedPatchRetries = 0
    }
    if (turn.pendingPatch?.messageId === messageId) {
      return
    }
    const latest = liveActivityRenderState(turn)
    if (turn.lastPatchedKey !== undefined && latest.key === turn.lastPatchedKey) {
      clearTrailingPatchTimer(turn)
      return
    }
    if (!params.isWatching() || !(turns.get(externalId)?.includes(slot) ?? false)) {
      return
    }
    if (latest.key !== render.key) {
      const activeClient = getClient(slot.accountId)
      if (activeClient && now() - slot.lastUpdatedAt >= patchThrottleMs) {
        clearTrailingPatchTimer(turn)
        void sendPatch(activeClient, latest)
      } else {
        scheduleTrailing()
      }
      return
    }
    if (
      outcome === 'rejected' &&
      !turn.trailingPatchTimer &&
      getClient(slot.accountId) &&
      (turn.failedPatchRetries ?? 0) < MAX_FAILED_PATCH_RETRIES
    ) {
      turn.failedPatchRetries = (turn.failedPatchRetries ?? 0) + 1
      scheduleTrailing(patchThrottleMs)
    }
  }
  const next = liveActivityRenderState(turn)
  const currentKey = effectiveRenderKey(turn, slot.statusRef)
  if (currentKey !== undefined && next.key === currentKey) {
    clearTrailingPatchTimer(turn)
    return
  }
  if (client && nowMs - slot.lastUpdatedAt >= patchThrottleMs) {
    clearTrailingPatchTimer(turn)
    await sendPatch(client, next)
    return
  }
  if (client) {
    scheduleTrailing()
  }
}
