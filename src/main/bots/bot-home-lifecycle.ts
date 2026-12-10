// A person's Home Chat over its life: opened as it is while it belongs to the agent, else replaced by a
// new one that takes over its queued messages and its Home name.
import { randomUUID } from 'node:crypto'
import { isBotAgent, type Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import {
  botHome,
  botHomeKey,
  botHomeOfSession,
  botHomeOpenable,
  botHomes,
  botHomeAgent,
  sameBotHome,
  type BotHomeOf
} from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { carryQueuedMessages, warnCarryIncomplete } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import { botHomeRootOf, nameNewHome } from './bot-home-chat-name'
import { InvalidArgumentError } from '../runtime/rpc/core'
import {
  lineageLiveSession,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** Why a chat cannot become a person's Home; null when it can. One rule for replace and promote. */
export type AdoptionRefusal =
  | 'same-chat'
  | 'already-home'
  | 'group-chat'
  | 'thread-linked'
  | 'other-person'
  | 'not-eligible'
  | 'agent'

export function adoptionRefusal(
  host: BotChatHost,
  bot: Bot,
  of: BotHomeOf,
  replacedSessionId: string,
  nextSessionId: string,
  deps: Pick<BotChatDependencies, 'isThreadLinked' | 'homeOfChat'>
): AdoptionRefusal | null {
  const rootOf = botHomeRootOf(host)
  const replacedRoot = rootOf(replacedSessionId)
  const nextRoot = rootOf(nextSessionId)
  if (nextSessionId === replacedSessionId || nextRoot === replacedRoot) {
    return 'same-chat'
  }
  if (new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId))).has(nextRoot)) {
    return 'already-home'
  }
  if (isBotGroupMemberSession(nextSessionId) || isBotGroupMemberSession(nextRoot)) {
    return 'group-chat'
  }
  if (
    deps.isThreadLinked?.(nextSessionId) === true ||
    (nextRoot !== nextSessionId && deps.isThreadLinked?.(nextRoot) === true)
  ) {
    return 'thread-linked'
  }
  if (deps.homeOfChat && botHomeKey(deps.homeOfChat(bot, nextSessionId)) !== botHomeKey(of)) {
    return 'other-person'
  }
  const nextRecord = host.deps.store.getConversation(nextSessionId)
  if (
    !nextRecord ||
    host.deps.store.isSessionUnreadable?.(nextSessionId) ||
    host.deps.store.isSessionInBackground?.(nextSessionId) ||
    !host.isSessionTabVisible(nextSessionId) ||
    !botOfHomeWorkspace([bot], nextRecord.location.workspaceId)
  ) {
    return 'not-eligible'
  }
  if (of === 'owner' ? !isBotAgent(nextRecord.provider) : nextRecord.provider !== bot.agent) {
    return 'agent'
  }
  return null
}

const ADOPTION_REFUSAL_MESSAGES: Record<AdoptionRefusal, string> = {
  'same-chat': 'That chat is already the Home Chat.',
  'already-home': 'That chat is already a Home Chat.',
  'group-chat': 'A group chat can’t be the Home Chat.',
  'thread-linked': 'A thread-linked chat can’t be the Home Chat.',
  'other-person': 'That chat is another person’s Home Chat.',
  'not-eligible': 'That chat can’t be the Home Chat.',
  agent: 'That chat runs another agent and can’t be the Home Chat.'
}

export const adoptionRefusalMessage = (refusal: AdoptionRefusal): string =>
  ADOPTION_REFUSAL_MESSAGES[refusal]

/** Refuses a caller that is not that person's Home, by /clear root; people and non-bot agents pass null. */
export function assertCallerHomeOf(
  host: BotChatHost,
  bot: Bot,
  of: BotHomeOf,
  callerSessionId: string | null,
  action: string
): void {
  if (callerSessionId === null) {
    return
  }
  const callerOf = botHomeOfSession(bot, callerSessionId, botHomeRootOf(host))
  if (!callerOf || !sameBotHome(callerOf, of)) {
    throw new InvalidArgumentError(`Only the bot’s own Home Chat can ${action}.`)
  }
}

export function botHomeLifecycle(
  deps: Pick<
    BotChatDependencies,
    | 'bots'
    | 'createChat'
    | 'showTab'
    | 'isTabActive'
    | 'activateTab'
    | 'closeChat'
    | 'handOverRuns'
    | 'dropUnreadMail'
    | 'isThreadLinked'
    | 'homeOfChat'
  >
) {
  /** Retired first, so a failure restores the old tab and leaves the agent pointing at its old Home. */
  const replace = async (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> => {
    // A removed or declined teammate never gets a chat made for them.
    if (!botHomeOpenable(bot, of)) {
      throw new Error('bot_not_shared')
    }
    const replaced = botHome(bot, of)
    const hadOld = Boolean(replaced && host.deps.store.getConversation(replaced))
    // Read before the close, which makes another tab its workspace's active one.
    const wasActive =
      hadOld && replaced !== null && of === 'owner' && deps.isTabActive?.(bot, replaced) === true
    if (hadOld && replaced) {
      const closed = await deps.closeChat(replaced)
      if (!closed.stopped) {
        throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
      }
    }
    const sessionId = randomUUID()
    let saved: Bot
    try {
      await deps.createChat(bot, sessionId, of)
      // Saved before anything else can fail, so the agent never loses a Home it made.
      saved = await deps.bots.setHome(bot.id, of, { sessionId, agent: bot.agent })
    } catch (error) {
      if (hadOld && replaced && of === 'owner') {
        const restore = wasActive && deps.activateTab ? deps.activateTab : deps.showTab
        await restore(bot, replaced).catch(() => undefined)
      }
      throw error
    }
    if (wasActive) {
      await deps
        .activateTab?.(saved, sessionId)
        .catch((error: unknown) =>
          console.warn('[bots] the new Home tab was not brought to the front:', error)
        )
    }
    await deps.handOverRuns?.(saved, of, replaced, sessionId)
    warnCarryIncomplete(await carryQueuedMessages(host, replaced, sessionId), {
      botId: bot.id,
      from: replaced,
      to: sessionId
    })
    await deps.dropUnreadMail(bot, replaced)
    await nameNewHome(host, saved, of, sessionId, replaced)
    return sessionId
  }

  // Tracks post-commit finalization so a retry can finish naming/handoff if it failed after setHome.
  const pendingAdoptions = new Map<
    string,
    { replacedRoot: string; oldSessionId: string; nextSessionId: string }
  >()

  const finalizeAdoptedHome = async (
    host: BotChatHost,
    saved: Bot,
    of: BotHomeOf,
    replacedRoot: string,
    oldSessionId: string,
    nextSessionId: string
  ): Promise<void> => {
    const key = `${saved.id}:${botHomeKey(of)}`
    pendingAdoptions.set(key, { replacedRoot, oldSessionId, nextSessionId })
    await deps.handOverRuns?.(saved, of, oldSessionId, nextSessionId)
    await carryQueuedMessages(host, oldSessionId, nextSessionId)
    await deps.dropUnreadMail(saved, replacedRoot)
    if (oldSessionId !== replacedRoot) {
      await deps.dropUnreadMail(saved, oldSessionId)
    }
    await nameNewHome(host, saved, of, nextSessionId, oldSessionId)
    pendingAdoptions.delete(key)
  }

  /** Adopts an existing continuation chat in the bot's home folder as the new Home, retiring the
   *  stopped Home it replaced so mail and runs route to the continuation. */
  const adopt = async (
    host: BotChatHost,
    bot: Bot,
    of: BotHomeOf,
    replacedSessionId: string,
    nextSessionId: string
  ): Promise<Bot | null> => {
    if (!botHomeOpenable(bot, of) || nextSessionId === replacedSessionId) {
      return null
    }
    const rootOf = botHomeRootOf(host)
    const currentHome = botHome(bot, of)
    const replacedRoot = rootOf(replacedSessionId)
    const nextRoot = rootOf(nextSessionId)
    const pendingKey = `${bot.id}:${botHomeKey(of)}`
    const pending = pendingAdoptions.get(pendingKey)
    if (
      currentHome === nextSessionId &&
      pending &&
      pending.nextSessionId === nextSessionId &&
      pending.replacedRoot === replacedRoot
    ) {
      await finalizeAdoptedHome(host, bot, of, replacedRoot, pending.oldSessionId, nextSessionId)
      return bot
    }
    if (!currentHome || rootOf(currentHome) !== replacedRoot || nextRoot === replacedRoot) {
      return null
    }
    const refusal = adoptionRefusal(host, bot, of, replacedSessionId, nextSessionId, deps)
    if (refusal !== null) {
      return null
    }
    const nextRecord = host.deps.store.getConversation(nextSessionId)
    if (!nextRecord) {
      return null
    }
    const oldSessionId =
      currentHome !== replacedSessionId &&
      !host.isSessionTabVisible(replacedSessionId) &&
      host.isSessionTabVisible(currentHome)
        ? currentHome
        : host.deps.store.getConversation(replacedSessionId)
          ? replacedSessionId
          : currentHome
    const hadOld = Boolean(host.deps.store.getConversation(oldSessionId))
    const wasActive = hadOld && of === 'owner' && deps.isTabActive?.(bot, oldSessionId) === true
    if (hadOld) {
      const closed = await deps.closeChat(oldSessionId)
      if (!closed.stopped) {
        throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
      }
    }
    // The close awaited: the target may have stopped or moved since it was read. Never write a Home
    // to a chat that no longer takes mail, and never leave the bot without a Home after closing one.
    const liveNext = lineageLiveSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sessionId, location and conversationCommand are read.
      host.deps.store as unknown as AgentSessionRecordReader,
      nextSessionId
    )
    const liveRecord = liveNext ? host.deps.store.getConversation(liveNext.sessionId) : null
    if (
      !liveNext ||
      liveNext.sessionId !== nextSessionId ||
      !liveRecord ||
      host.deps.store.isSessionUnreadable?.(nextSessionId) ||
      host.deps.store.isSessionInBackground?.(nextSessionId) ||
      !host.isSessionTabVisible(nextSessionId) ||
      (of === 'owner' ? !isBotAgent(liveRecord.provider) : liveRecord.provider !== bot.agent)
    ) {
      await replace(host, bot, of)
      return null
    }
    const nextAgent =
      of === 'owner' && isBotAgent(nextRecord.provider) && nextRecord.provider !== bot.agent
        ? nextRecord.provider
        : undefined
    let saved: Bot
    try {
      saved = await deps.bots.setHome(
        bot.id,
        of,
        { sessionId: nextSessionId, agent: nextAgent ?? bot.agent },
        nextAgent
      )
    } catch (error) {
      if (hadOld && of === 'owner') {
        const restore = wasActive && deps.activateTab ? deps.activateTab : deps.showTab
        await restore(bot, oldSessionId).catch(() => undefined)
      }
      throw error
    }
    if (wasActive) {
      await deps
        .activateTab?.(saved, nextSessionId)
        .catch((error: unknown) =>
          console.warn('[bots] the adopted Home tab was not brought to the front:', error)
        )
    }
    await finalizeAdoptedHome(host, saved, of, replacedRoot, oldSessionId, nextSessionId)
    return saved
  }

  /** Judged by the agent the Home belongs to, not the CLI it runs, so an in-chat switch keeps it. */
  const open = (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> | string => {
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    if (!record) {
      return replace(host, bot, of)
    }
    if (botHomeAgent(bot, of) === bot.agent) {
      return record.sessionId
    }
    if (record.provider !== bot.agent) {
      return replace(host, bot, of)
    }
    return deps.bots.setHome(bot.id, of, { sessionId: record.sessionId, agent: bot.agent }).then(
      () => record.sessionId,
      (error: unknown) => {
        console.warn('[bots] the agent a Home Chat was kept for was not recorded:', error)
        return record.sessionId
      }
    )
  }

  return { replace, adopt, open }
}
