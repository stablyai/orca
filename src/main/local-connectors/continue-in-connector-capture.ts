// Captures in-flight turn completions that finish while `openAnchorThread` is awaiting network I/O
// and enqueues their final reply into the durable local connector reply journal.
import { JOURNAL_CONNECTOR_REPLY_PROSE_BYTES } from '../../shared/agent-session/journal/journal-connector-reply'
import { connectorReplyWords } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { deriveNativeChatRowContent } from '../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import {
  localReplyAccount,
  localTurnReplyDeliveryId
} from '../external-conversations/local-connector-replies'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { CapturedTurnCompletion } from './continue-in-connector-contract'
import { enqueueLocalFilledReply } from './disconnect-replies'

let completionSubSeq = 0

export function watchSessionTurnCompletion(
  sessionIds: readonly string[],
  onCompleted: (completion: CapturedTurnCompletion) => void
): () => void {
  const chatHost = getStructuredAgentSessionHost()
  if (!chatHost?.subscribeTurnCompletions) {
    return () => {}
  }
  const watched = new Set(sessionIds)
  return chatHost.subscribeTurnCompletions({
    id: `continue-in-connector-${++completionSubSeq}`,
    emit: (event) => {
      if (event.type !== 'completion' || !watched.has(event.completion.sessionId)) {
        return
      }
      onCompleted({
        sessionId: event.completion.sessionId,
        turnId: event.completion.turnId,
        completedAt: event.completion.completedAt
      })
    }
  })
}

export async function enqueueCapturedSessionTurnReply(
  link: ExternalConversationLink,
  completion: CapturedTurnCompletion
): Promise<void> {
  const chatHost = getStructuredAgentSessionHost()
  const journal = chatHost?.deps.store.connectorReplies?.()
  const account = localReplyAccount(link)
  if (!chatHost || !journal || !account) {
    return
  }
  const reads = await chatHost.journalReads(completion.sessionId).catch(() => null)
  const win = await reads?.operationWindow({ turnIds: [completion.turnId] }).catch(() => null)
  const items = win?.snapshot.items ?? []
  const parts: string[] = []
  let turnStartedAt: number | null = null
  for (const item of items) {
    const body = item.body
    if (body.kind === 'status' && body.turnLifecycle?.turnId === completion.turnId) {
      turnStartedAt = body.turnLifecycle.startedAt ?? turnStartedAt
    } else if (body.kind === 'message' && body.role === 'assistant') {
      const md = deriveNativeChatRowContent(body.blocks).markdown.trim()
      if (md) {
        parts.push(md)
      }
    }
  }
  const rawProse = parts.join('\n\n').trim()
  const prose = rawProse ? connectorReplyWords(rawProse, { bot: Boolean(link.bot) }) : null
  if (!prose) {
    return
  }
  await enqueueLocalFilledReply(journal, {
    account,
    deliveryId: localTurnReplyDeliveryId(
      link.externalId,
      turnStartedAt,
      completion.completedAt,
      prose
    ),
    conversation: { source: link.source, externalId: link.externalId },
    sessionId: completion.sessionId,
    prose: capAnswer(prose, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES),
    filledAt: completion.completedAt,
    ...(turnStartedAt !== null ? { turnStartedAt } : {})
  })
}
