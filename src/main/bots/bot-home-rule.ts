// Who may change a bot's Home Chat: the bot's own Home Chat, by /clear root.
import type { Bot } from '../../shared/bot-types'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { BotChatHost } from './bot-chat-session'

/** A chat's Home is its /clear root: `orca bot chats` prints roots, callers report live successors. */
export function botChatHomeRoot(host: BotChatHost): (id: string) => string {
  return createChatOrcaSessionIdResolver({
    listRecords: host.deps.store.listConversations,
    lineageRevision: host.deps.store.lineageRevision
  })
}

/** Refuses a caller that is not the owner's Home Chat; people and non-bot agents have no caller. */
export function assertCallerIsHome(
  host: BotChatHost,
  bot: Bot,
  callerSessionId: string | null | undefined,
  action: string
): void {
  const root = botChatHomeRoot(host)
  if (
    callerSessionId != null &&
    (!bot.chatSessionId || root(callerSessionId) !== root(bot.chatSessionId))
  ) {
    throw new InvalidArgumentError(`Only the bot’s own Home Chat can ${action}.`)
  }
}
