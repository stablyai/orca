import { createHash } from 'node:crypto'
import { chatPaneKeySessionId } from '../../shared/agent-session/view/chat-pane-address'
import {
  JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
  type JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import type { ConversationEvent } from './external-conversation-events'
import { connectorFailureSentence } from '../../shared/connectors/connector-failure-copy'

type Filled = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export const LOCAL_REPORT_DELIVERY_PREFIX = 'report:'

export function localTurnReplyDeliveryId(
  externalId: string,
  turnId: number | null,
  at: number,
  prose: string
): string {
  const hash = createHash('sha256')
    .update(`${externalId}\0${turnId ?? ''}\0${at}\0${prose}`)
    .digest('hex')
    .slice(0, 24)
  return `${LOCAL_REPORT_DELIVERY_PREFIX}${hash}`
}

/** Extracts the prose from a non-outbox conversation-owned turn-ended event, if any. */
export function localOwnedTurnReplyProse(
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
): string | undefined {
  return !event.stateOnly && event.origin === 'delivery'
    ? event.lastAssistantMessage?.trim() || undefined
    : undefined
}

/** Persists a non-outbox owned turn-end reply into the reply outbox so it survives restarts. */
export async function enqueueLocalTurnReply(
  journal: ConnectorReplyJournal | null | undefined,
  account: string,
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
): Promise<boolean> {
  const prose = localOwnedTurnReplyProse(event)
  if (!prose || !journal?.enqueueFilled) {
    return false
  }
  await journal.enqueueFilled({
    account,
    deliveryId: localTurnReplyDeliveryId(
      event.conversation.externalId,
      event.turnId,
      event.at,
      prose
    ),
    conversation: event.conversation,
    sessionId: chatPaneKeySessionId(event.paneKey) ?? event.paneKey,
    prose: capAnswer(prose, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES),
    filledAt: event.at,
    ...(event.turnId !== null ? { turnStartedAt: event.turnId } : {})
  })
  return true
}

/** Why a row's turn failed, as Slack words it, when the chat could tell; else null. */
export function localFailureText(
  { outcome, failure }: Filled['fill'],
  botName: string | undefined,
  at = Date.now()
): string | null {
  return failure && (outcome === 'failed' || outcome === 'interrupted')
    ? connectorFailureSentence(failure, { botName, platform: process.platform }, at)
    : null
}

export function localReplyText(fill: Filled['fill'], botName?: string): string | null {
  const { outcome, prose, toolsRan } = fill
  if (outcome === 'quiet' || outcome === 'unattributed' || outcome === 'stop_covered') {
    return null
  }
  if (outcome === 'answered' && prose) {
    return prose
  }
  return localFailureText(fill, botName) ?? outcomeSentence(outcome, 'Orca', toolsRan)
}

export async function drainLocalReplies(
  journal: ConnectorReplyJournal,
  account: string,
  source: string,
  page: JournalConnectorReplyRow[],
  deliver: (first: Filled, ids: string[]) => Promise<boolean>,
  onFailure?: (error: unknown) => void
): Promise<void> {
  const groups = new Map<string, Filled[]>()
  for (const row of page) {
    if (row.account !== account || row.conversation.source !== source || !row.fill) {
      continue
    }
    const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
    groups.set(key, [...(groups.get(key) ?? []), { ...row, fill: row.fill }])
  }
  for (const group of groups.values()) {
    const ids = group.map((row) => row.deliveryId)
    try {
      if (await deliver(group[0], ids)) {
        await journal.sent(ids.map((deliveryId) => ({ account, deliveryId })))
      }
    } catch (error) {
      if (!onFailure) {
        throw error
      }
      onFailure(error)
    }
  }
}
