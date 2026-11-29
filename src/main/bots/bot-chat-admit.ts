// A person's message to a bot's Chat that its caller waits on only until the Chat holds it.
import { agentSessionSendSubmission } from '../../shared/agent-session/agent-session-wire'
import type { BotChatSendAnswer, botChatSessions } from './bot-chat-session'

/** Sends `text` as the person, as `sendToChat` does (queued behind a running turn, sent now when
 *  idle), settling once the Chat holds it rather than once the agent takes it: an at-rest Chat's
 *  agent may take a minute to start. Throws when the Chat refuses or rejects it. Its delivery runs
 *  on; a later failure shows on the message in the Chat, as for any send. */
export function admitToChat(
  chats: Pick<ReturnType<typeof botChatSessions>, 'sendToChat'>,
  botId: string,
  text: string
): Promise<void> {
  return new Promise<BotChatSendAnswer>((answered, failed) => {
    chats.sendToChat(botId, text, undefined, undefined, answered).catch((error: unknown) => {
      failed(error)
      console.warn('[bots] a message to the Chat failed:', error)
    })
  }).then((answer) => {
    if (!answer.ok) {
      throw new Error(answer.refusal.message)
    }
    if (agentSessionSendSubmission(answer.value)?.dispatchState === 'rejected') {
      throw new Error("The bot's Chat did not take the message.")
    }
  })
}
