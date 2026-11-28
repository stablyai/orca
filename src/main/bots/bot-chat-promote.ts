// Promoting an existing chat to the Home Chat: the one it replaces stops and stays in history.
import type { Bot } from '../../shared/bot-types'
import { carryQueuedMessages, warnCarryIncomplete } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-contract'
import { nameNewHome } from './bot-home-chat-name'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

/** A chat's Home is its /clear root: `orca bot chats` prints roots, callers report live successors. */
export function botChatHomeRoot(host: BotChatHost): (id: string) => string {
  return createChatOrcaSessionIdResolver({
    listRecords: host.deps.store.listConversations,
    lineageRevision: host.deps.store.lineageRevision
  })
}

/** Refuses a caller that is not the bot's Home Chat, by /clear root; people have no caller. */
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

export async function promoteBotChat(input: {
  deps: Pick<BotChatDependencies, 'bots' | 'closeChat' | 'dropUnreadMail'>
  host: BotChatHost
  bot: Bot
  sessionId: string
  /** The chat this call came from, when it came from one; checked again under the bot's lock. */
  callerSessionId: string | null
  /** Under the lock, the chat still taking this bot's mail; null when a /clear or close moved it on. */
  resolveTarget: (bot: Bot, sessionId: string) => { sessionId: string } | null
  /** The session running a chat now, without requiring it to take mail. */
  resolveLive: (host: BotChatHost, sessionId: string) => string
  /** Gives a bot whose close left it without a Home one again. */
  startFreshHome: (host: BotChatHost, bot: Bot) => Promise<string>
  show: (bot: Bot, sessionId: string) => Promise<string>
}): Promise<string> {
  const {
    deps,
    host,
    bot,
    sessionId,
    callerSessionId,
    resolveTarget,
    resolveLive,
    startFreshHome,
    show
  } = input
  const root = botChatHomeRoot(host)
  const home = bot.chatSessionId ? root(bot.chatSessionId) : null
  assertCallerIsHome(host, bot, callerSessionId, 'make another chat its Home Chat')
  const live = resolveTarget(bot, root(sessionId))
  if (!live) {
    throw new InvalidArgumentError('No chat of this bot takes mail with that id.')
  }
  // Already Home: a /clear moved the stored id, so show the live session rather than retire it.
  // A retry after setChatSession stops here too; the queue carry and mail drop ran only with the
  // call that retired the old Home, which is already closed.
  if (home !== null && root(live.sessionId) === home) {
    return show(bot, live.sessionId)
  }
  const target = host.deps.store.getConversation(live.sessionId)
  if (!target) {
    throw new Error('bot_chat_not_found')
  }
  // A send with no --chat replaces a Home Chat that runs another agent, ending it.
  if (target.provider !== bot.agent) {
    throw new InvalidArgumentError(
      `That chat runs ${target.provider}; only a ${bot.agent} chat can be this bot’s Home Chat.`
    )
  }
  const replaced = bot.chatSessionId
  // The old Home may have been /clear'd: close and carry from the session running it now.
  const replacedLive = replaced ? resolveLive(host, replaced) : null
  let adopted = live
  if (replacedLive && host.deps.store.getConversation(replacedLive)) {
    const closed = await deps.closeChat(replacedLive)
    if (!closed.stopped) {
      throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
    }
    // The close runs outside the bot lock: follow a /clear, or start a Home if the target stopped.
    const still = resolveTarget(bot, root(live.sessionId))
    if (!still) {
      await startFreshHome(host, bot)
      throw new InvalidArgumentError(
        'That chat stopped before it could be the Home Chat; a new Home Chat was started.'
      )
    }
    adopted = still
    const moved = host.deps.store.getConversation(adopted.sessionId)
    if (!moved || moved.provider !== bot.agent) {
      await startFreshHome(host, bot)
      throw new InvalidArgumentError(
        'That chat changed agent before it could be the Home Chat; a new Home Chat was started.'
      )
    }
  }
  await deps.bots.setChatSession(bot.id, adopted.sessionId)
  warnCarryIncomplete(await carryQueuedMessages(host, replacedLive, adopted.sessionId), {
    botId: bot.id,
    from: replacedLive,
    to: adopted.sessionId
  })
  // Mail is addressed to the /clear root, so end what the old Home never read by that id.
  await deps.dropUnreadMail(bot, replaced, 'moved-home')
  await nameNewHome(host, { ...bot, chatSessionId: adopted.sessionId }, replacedLive)
  return show(bot, adopted.sessionId)
}
