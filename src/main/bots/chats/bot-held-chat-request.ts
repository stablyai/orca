// A request bound for a chat whose last turn stopped at a usage limit queues there, and the sender is
// told why it waits. After any other failure the request runs as the chat's next turn.
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { chatHoldsAgentMail, heldChatContinuesAt } from './bot-chat-mail-hold'
import { botRequestSentNext, type BotRequestRecord } from '../requests/bot-request-view'

/** A chat a usage-limited turn holds; `home` when it is the bot's Home Chat. `continuesAt`: when Orca
 *  continues it by itself, read only for a bot's own current Home Chat. */
export type HeldChat = { chat: string; home: boolean; continuesAt?: number }

/** The chat a request goes to, when a usage-limited turn holds it; null when none does. */
export async function failureHeldChat(
  runtime: ChatHostRuntime,
  chat: string | null,
  home: boolean,
  ownHome = home
): Promise<HeldChat | null> {
  if (!chat || !(await chatHoldsAgentMail(runtime, chat))) {
    return null
  }
  return {
    chat,
    home,
    ...(ownHome ? { continuesAt: await heldChatContinuesAt(runtime, chat) } : {})
  }
}

const queuedInHeldChat = (bot: string, held: HeldChat) =>
  `${bot}'s ${held.home ? 'Home chat' : `chat ${held.chat}`} stopped at its usage limit, so this is queued there and has not started.`

/** That a request waits in a held chat and when Orca continues it; undefined without a time ahead. */
export function heldChatWaitsUntil(bot: string, held: HeldChat | null): string | undefined {
  return held?.continuesAt !== undefined && held.continuesAt > Date.now()
    ? `${queuedInHeldChat(bot, held)} Orca continues it at ${formatUsageLimitResetClock(held.continuesAt)}, then delivers this.`
    : undefined
}

/** The sender's next step: when a usage limit holds the chat, that the request waits and what
 *  unblocks it, instead of saying the bot has it. */
export function heldChatSentNext(
  record: BotRequestRecord,
  held: HeldChat | null | undefined,
  questionLinked: boolean
): string {
  if (!held) {
    return botRequestSentNext(record, questionLinked)
  }
  const bot = record.toBotName
  const inGroup = record.group !== undefined || isBotGroupMemberSession(held.chat)
  if (inGroup) {
    const waits = `${bot} reached its usage limit in the group, so this is queued and has not started. Orca tries it by itself later, so don't send it again; that try fails if ${bot} is still out of quota.`
    return record.purpose === 'status'
      ? `${waits} Nothing comes back.`
      : `${waits} Tell the asker in one line that it is waiting on that.`
  }
  const waits =
    heldChatWaitsUntil(bot, held) ??
    `${queuedInHeldChat(bot, held)} If it still waits once the workspace is awake and quota is available, ${bot}'s owner may need to continue the chat.`
  return record.purpose === 'status'
    ? `${waits} Nothing comes back.`
    : `${waits} Its answer comes back as usual once it runs. Tell the asker in one line that it is waiting on that.`
}
