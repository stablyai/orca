// Live turn-activity state and turn-end status/reply resolution for Lark.
import type { JournalConnectorReplyOutcome } from '../../shared/agent-session/journal/journal-connector-reply'
import { connectorReplyTurnOutcome } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { ConnectorFailure } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  localReplyText,
  localTurnReplyDeliveryId
} from '../external-conversations/local-connector-replies'
import { LARK_STEP_TITLE_MAX_CHARS, clipCardChars } from './lark-progress-cards'

export type LarkTurnActivityState = {
  singleCard?: boolean
  currentActivity?: string
  planSteps?: ConnectorTurnActivityStep[]
  lastPatchedKey?: string
  pendingPatch?: { messageId: string; key: string; count: number }
  trailingPatchTimer?: ReturnType<typeof setTimeout>
  failedPatchRetries?: number
}

const MAX_TRACKED_PLAN_STEPS = 20

/** Records the latest live activity line and bounded explicit plan snapshot on a running turn. */
export function recordLarkTurnActivity(
  state: LarkTurnActivityState,
  event: { text?: string; steps?: readonly ConnectorTurnActivityStep[] }
): void {
  if (state.singleCard) {
    // Only fixed labels can reach the shared card. Tool arguments and plans stay local.
    state.currentActivity = /^Reading/i.test(event.text ?? '')
      ? 'Reading'
      : /^Testing/i.test(event.text ?? '')
        ? 'Testing'
        : 'Executing'
    return
  }
  const text = event.text ? clipCardChars(event.text, LARK_STEP_TITLE_MAX_CHARS) : ''
  if (text) {
    state.currentActivity = text
  }
  state.planSteps = event.steps?.length
    ? event.steps.slice(0, MAX_TRACKED_PLAN_STEPS).map((step) => ({
        title: clipCardChars(step.title, LARK_STEP_TITLE_MAX_CHARS),
        status: step.status
      }))
    : undefined
}

export function resolveLarkSettledStatusKind(outcome: string): 'done' | 'failed' {
  if (
    outcome === 'failed' ||
    outcome === 'interrupted' ||
    outcome === 'cleared' ||
    outcome === 'not_found'
  ) {
    return 'failed'
  }
  return 'done'
}

export function resolveLarkSettledTurnFields(
  fill: { tookMs?: number; filledAt: number },
  claimed?: { createdAt?: number }
): { tookMs?: number } {
  const derivedMs =
    claimed?.createdAt !== undefined && fill.filledAt > claimed.createdAt
      ? fill.filledAt - claimed.createdAt
      : undefined
  const tookMs = fill.tookMs ?? derivedMs
  return tookMs !== undefined ? { tookMs } : {}
}

/** Resolves the footer text for a new final answer card (omits duration when the folded card above shows it). */
export function resolveLarkAnswerFooter(
  botName: string,
  fill: { outcome: string; tookMs?: number },
  hasFoldedStatusCard: boolean
): string {
  return !hasFoldedStatusCard && fill.outcome === 'answered' && fill.tookMs !== undefined
    ? `${botName} · Took ${Math.max(1, Math.round(fill.tookMs / 1_000))}s`
    : botName
}

/** Maps a direct (no-journal) turn-ended event through the same outcome/copy helpers as the outbox path. */
export function buildDirectLarkTurnReply(
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
  botName: string,
  startedAt?: number,
  nowMs = event.at
): {
  fill: {
    outcome: JournalConnectorReplyOutcome
    answerDeliveryId: string
    prose?: string
    failure?: ConnectorFailure
    tookMs?: number
    filledAt: number
  }
  markdown: string | null
} | null {
  if (event.stateOnly || event.origin !== 'delivery') {
    return null
  }
  const resolved = connectorReplyTurnOutcome({
    outcome: event.stopReason ?? 'success',
    prose: event.lastAssistantMessage?.trim() ?? '',
    bot: true
  })
  const tookMs = startedAt !== undefined ? Math.max(0, nowMs - startedAt) : undefined
  const fill = {
    outcome: resolved.outcome,
    answerDeliveryId: localTurnReplyDeliveryId(
      event.conversation.externalId,
      event.turnId,
      event.at,
      resolved.prose ?? resolved.outcome
    ),
    ...(resolved.prose ? { prose: resolved.prose } : {}),
    ...(event.failure && (resolved.outcome === 'failed' || resolved.outcome === 'interrupted')
      ? { failure: event.failure }
      : {}),
    ...(resolved.outcome === 'answered' && tookMs !== undefined ? { tookMs } : {}),
    filledAt: nowMs
  }
  // On the direct path the emitter already strips quiet/already-posted turns to empty prose.
  return {
    fill,
    markdown: resolved.outcome === 'no_answer' ? null : localReplyText(fill, botName)
  }
}
