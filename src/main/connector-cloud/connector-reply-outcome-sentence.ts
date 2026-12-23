import { publicProviderError } from '../../shared/connectors/connector-failure-contract'
import type { ConnectorReplyClient } from './connector-reply-outbox'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'

// The kill-switch drain's own words for a row with no prose; the cloud words the outbox's.
const NO_ANSWER = 'No reply was written. Ask again if you still need one.'
const TOOLS_RAN_NOTE = 'Some actions may have run; check before asking again.'

/** What the thread reads for an outcome with no prose (design §5). */
export function outcomeSentence(
  outcome: JournalConnectorReplyOutcome,
  hostName: string,
  toolsRan?: boolean
): string {
  switch (outcome) {
    case 'no_answer':
      return toolsRan ? `${NO_ANSWER} ${TOOLS_RAN_NOTE}` : NO_ANSWER
    case 'answered':
    case 'quiet':
      return `Done on ${hostName}, without a written answer.`
    case 'interrupted':
    case 'failed':
      return `The agent on ${hostName} stopped before it answered. Send again to retry.`
    case 'cancelled':
    case 'withdrawn':
    case 'stop_covered':
      return `Stopped on ${hostName}.`
    case 'cleared':
      return 'The chat was cleared in Orca before this was answered. Ask again.'
    case 'not_found':
      return `Orca on ${hostName} no longer has this request. Ask again.`
    case 'unattributed':
      return `Done on ${hostName}, answered together with the earlier messages.`
  }
}

function slackBotName(
  client: Pick<ConnectorReplyClient, 'replyBotName'>,
  sessionId: string
): string {
  try {
    const value = client.replyBotName?.(sessionId)
    const name = typeof value === 'string' ? value.trim() : ''
    const words = name.split(' ')
    const plain =
      /^[\p{L}\p{N}\p{Extended_Pictographic}][\p{L}\p{M}\p{N}\p{Extended_Pictographic}’'-]*$/u
    if (
      name.length <= 40 &&
      words.length <= 4 &&
      words.every((word, i) => {
        const part = i < words.length - 1 ? word.replace(/\.$/, '') : word
        return part.split('_').every((piece) => plain.test(piece))
      })
    ) {
      return name
    }
  } catch {
    // The bot may be unavailable while a saved reply drains.
  }
  return 'The bot'
}

export function drainReplyText(
  {
    fill,
    conversation,
    sessionId
  }: Pick<JournalConnectorReplyRow, 'conversation' | 'sessionId'> & {
    fill: NonNullable<JournalConnectorReplyRow['fill']>
  },
  client: Pick<ConnectorReplyClient, 'hostName' | 'replyBotName'>
): string {
  if (fill.outcome === 'answered' && fill.prose) {
    return fill.prose
  }
  if (conversation.source === 'slack' && fill.outcome === 'failed') {
    const actor = slackBotName(client, sessionId)
    if (fill.failure?.category !== 'agent_error') {
      return fill.failure?.category === 'unconfirmed'
        ? `${actor} may still finish. Check Orca before asking again.`
        : `${actor} stopped.`
    }
    const reason = publicProviderError(fill.failure.providerError)
    return reason
      ? `${actor} stopped. ${reason}. Send again to retry.`
      : `${actor} stopped. Send again to retry.`
  }
  return outcomeSentence(fill.outcome, client.hostName(), fill.toolsRan)
}
