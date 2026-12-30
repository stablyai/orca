import { randomUUID } from 'node:crypto'
import type { ConnectorAnswer } from '../../shared/connectors/connector-cloud-contract'
import { currentChat } from './external-conversation-chat'
import { answerChatPrompt } from './external-conversation-chat-prompts'
import type { ConversationEvents } from './external-conversation-events'
import { requireLink } from './external-conversation-links'
import type { ExternalConversationHost } from './external-conversation-host'
import type {
  ExternalConversationSeam,
  ExternalConversationSeamDeps
} from './external-conversation-seam'
import {
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

export type AnswerMeta = Pick<ConnectorMessage, 'asker' | 'reply' | 'sent'> & {
  deliveryId?: string
  /** Asked once more when the answer's turn in its chat comes. */
  mayStillAnswer?: () => boolean
}

export type AnswerSeam = Pick<ExternalConversationSeamDeps, 'store'> & {
  events: ConversationEvents | null
  send?: ExternalConversationSeam['send']
}

/** A connector's answer to the prompt its conversation's agent shows. */
export async function answerConversation(
  host: ExternalConversationHost,
  seam: AnswerSeam,
  key: ConversationKey,
  answer: { promptId: string; signal: AbortSignal } & ConnectorAnswer & AnswerMeta
): Promise<Delivery> {
  if (answer.signal.aborted) {
    return refused('connectors_disabled')
  }
  const { link } = requireLink(seam.store, key)
  // An answer is a delivery too, so a bot's is checked against the bot (paused, gone, bots off).
  const botRefusal = link.bot && (host.bots ? host.bots.refusal(link.bot.botId) : 'bot_not_found')
  if (botRefusal) {
    return refused(botRefusal)
  }
  const { asker, mayStillAnswer } = answer
  const deliverMessage = seam.send
    ? (text: string, questionId: string) => {
        const prepare =
          asker && mayStillAnswer
            ? async () =>
                mayStillAnswer() ? { ...asker, text } : refused('conversation_cancelled')
            : undefined
        try {
          return seam.send!(
            host,
            key,
            answer.deliveryId ?? `prompt-answer:${answer.promptId}:${randomUUID()}`,
            {
              text,
              answerAsyncQuestionId: questionId,
              ...(asker ? { asker: { ...asker, text } } : {}),
              ...(answer.reply ? { reply: answer.reply } : {}),
              ...(answer.sent ? { sent: answer.sent } : {})
            },
            prepare
          ).catch(() => ({ outcome: 'unknown' as const, reason: 'writer_failed' as const }))
        } catch {
          // Pre-admission sync throw (e.g. receipt storage error): nothing started, safe to release claim.
          return Promise.resolve(refused('agent_not_reachable'))
        }
      }
    : undefined
  // The cloud knows of its own answer, so it is never told as answered in Orca. Taken before the
  // agent hears it: the agent may work on before the answer settles.
  let keep: (() => void) | undefined
  // Kept unless it surely landed: an unproven one at worst reads answered in Orca, as before.
  let outcome: Delivery | null = null
  try {
    const chat = currentChat(host.chat) ?? (await host.chat?.ensure()) ?? null
    outcome = await answerChatPrompt(
      chat,
      link,
      answer,
      (promptId) => {
        keep = seam.events?.answering(link.paneKey, promptId)
      },
      deliverMessage
    )
    return outcome
  } finally {
    if (outcome?.outcome !== 'accepted') {
      keep?.()
    }
  }
}
