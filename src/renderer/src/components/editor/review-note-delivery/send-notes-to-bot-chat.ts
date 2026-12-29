import { sendStructuredAgentSessionMessage } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { structuredSendOutcomeResult } from '@/lib/agent-session/messaging/agent-message-send'
import type { ActiveAgentNotesSendResult } from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'
import { readHostBots } from '@/lib/bot-catalog'
import { canTakeTask } from '@/lib/bot-host-views'
import { botTarget, isSameBot } from '@/lib/bot-hosts'
import { readBotChats } from '@/components/bots/chat-tree/use-bot-chat-tree'
import type { NotesSendBotChatTarget } from './notes-send-bot-chat-targets'

/** Delivers the notes to a bot chat as its next message, wherever the chat's host runs it. Nothing
 *  opens or moves: like a send to a workspace agent, it leaves the view where it is. */
export async function sendNotesToBotChat(
  target: NotesSendBotChatTarget,
  prompt: string
): Promise<ActiveAgentNotesSendResult> {
  // The pick can be minutes old: the bot may be paused or out of reach, and the chat closed, since.
  const bot = readHostBots(target.bot.hostId).find((entry) => isSameBot(entry, target.bot))
  const chat = bot ? readBotChats(bot).find((entry) => entry.chatId === target.chat.chatId) : null
  if (!bot || !canTakeTask(bot) || !chat || chat.closed) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const sent = sendStructuredAgentSessionMessage({
    sessionId: chat.liveSessionId ?? chat.chatId,
    target: botTarget(bot),
    text: prompt.trim(),
    callerKeepsText: true
  })
  if (!sent) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  return structuredSendOutcomeResult(await sent.outcome)
}
