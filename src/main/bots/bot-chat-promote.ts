// Promoting an existing chat to the Home Chat: the one it replaces stops and stays in history.
import type { Bot } from '../../shared/bot-types'
import { carryQueuedMessages, warnCarryIncomplete } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import { nameNewHome } from './bot-home-chat-name'
import { assertCallerIsHome, botChatHomeRoot } from './bot-home-rule'
import { InvalidArgumentError } from '../runtime/rpc/core'

export async function promoteBotChat(input: {
  deps: Pick<BotChatDependencies, 'bots' | 'closeChat' | 'dropUnreadMail'>
  host: BotChatHost
  bot: Bot
  sessionId: string
  /** The chat this call came from, when it came from one; checked again under the bot's lock. */
  callerSessionId: string | null
  /** Under the lock, the chat still taking this bot's mail; null when a /clear or close moved it on. */
  resolveTarget: (bot: Bot, sessionId: string) => { sessionId: string } | null
<<<<<<< HEAD
  /** The session running a chat now, without requiring it to take mail. */
  resolveLive: (host: BotChatHost, sessionId: string) => string
||||||| parent of a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
=======
>>>>>>> a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  /** Gives a bot whose close left it without a Home one again. */
  startFreshHome: (host: BotChatHost, bot: Bot) => Promise<string>
  show: (bot: Bot, sessionId: string) => Promise<string>
}): Promise<string> {
<<<<<<< HEAD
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
||||||| parent of a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  const { deps, host, bot, sessionId, callerSessionId, resolveTarget, show } = input
  // A chat's Home is its /clear root: `orca bot chats` prints roots, callers report live successors.
  const root = createChatOrcaSessionIdResolver({
    listRecords: host.deps.store.listConversations,
    lineageRevision: host.deps.store.lineageRevision
  })
=======
  const { deps, host, bot, sessionId, callerSessionId, resolveTarget, startFreshHome, show } = input
  // A chat's Home is its /clear root: `orca bot chats` prints roots, callers report live successors.
  const root = createChatOrcaSessionIdResolver({
    listRecords: host.deps.store.listConversations,
    lineageRevision: host.deps.store.lineageRevision
  })
>>>>>>> a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  const home = bot.chatSessionId ? root(bot.chatSessionId) : null
  assertCallerIsHome(host, bot, callerSessionId, 'make another chat its Home Chat')
  const live = resolveTarget(bot, root(sessionId))
  if (!live) {
    throw new InvalidArgumentError('No chat of this bot takes mail with that id.')
  }
  // Already Home: a /clear moved the stored id, so show the live session rather than retire it.
  // A retry after setHome stops here too; the queue carry and mail drop ran only with the call
  // that retired the old Home, which is already closed.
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
<<<<<<< HEAD
  const replacedLive = replaced ? resolveLive(host, replaced) : null
||||||| parent of a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  const replacedLive = replaced ? (resolveTarget(bot, replaced)?.sessionId ?? replaced) : null
=======
  const replacedLive = replaced ? (resolveTarget(bot, replaced)?.sessionId ?? replaced) : null
>>>>>>> a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  let adopted = live
  if (replacedLive && host.deps.store.getConversation(replacedLive)) {
    const closed = await deps.closeChat(replacedLive)
    if (!closed.stopped) {
      throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
    }
    // The close runs outside the bot lock: follow a /clear, or start a Home if the target stopped.
<<<<<<< HEAD
    const still = resolveTarget(bot, root(live.sessionId))
||||||| parent of a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
    // The close runs outside the bot lock: stop if the target was closed or moved on meanwhile.
    const still = resolveTarget(bot, live.sessionId)
    if (!still || still.sessionId !== live.sessionId) {
=======
    const still = resolveTarget(bot, live.sessionId)
>>>>>>> a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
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
<<<<<<< HEAD
  // The owner's Home: `of: 'owner'` is the first-class case of the per-person Home model.
  await deps.bots.setHome(bot.id, 'owner', adopted.sessionId)
  warnCarryIncomplete(await carryQueuedMessages(host, replacedLive, adopted.sessionId), {
    botId: bot.id,
    from: replacedLive,
    to: adopted.sessionId
  })
||||||| parent of a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  await deps.bots.setChatSession(bot.id, live.sessionId)
  await carryQueuedMessages(host, replacedLive, live.sessionId)
=======
  await deps.bots.setChatSession(bot.id, adopted.sessionId)
  await carryQueuedMessages(host, replacedLive, adopted.sessionId)
>>>>>>> a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  // Mail is addressed to the /clear root, so end what the old Home never read by that id.
  await deps.dropUnreadMail(bot, replaced, 'moved-home')
<<<<<<< HEAD
  await nameNewHome(
    host,
    { ...bot, chatSessionId: adopted.sessionId },
    'owner',
    adopted.sessionId,
    replacedLive
  )
||||||| parent of a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  await nameNewHome(host, { ...bot, chatSessionId: live.sessionId }, replacedLive)
  return show(bot, live.sessionId)
=======
  await nameNewHome(host, { ...bot, chatSessionId: adopted.sessionId }, replacedLive)
>>>>>>> a69be7b1d7f (fix(bots): follow the target through the close and recover a lost Home)
  return show(bot, adopted.sessionId)
}
