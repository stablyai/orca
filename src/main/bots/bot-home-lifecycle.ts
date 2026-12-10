// A person's Home Chat over its life: opened as it is while it belongs to the agent, else replaced by a
// new one that takes over its queued messages and its Home name.
import { randomUUID } from 'node:crypto'
import { isBotAgent, type Bot } from '../../shared/bot-types'
import type { StructuredAgentId } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import {
  botHome,
  botHomeKey,
  botHomeOpenable,
  botHomes,
  botHomeAgent,
  type BotHomeOf
} from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { carryQueuedMessages } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import type { AgentSessionWireRefusal } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { deliver, type BotChatSender, type BotRunFields, type Delivered } from './bot-chat-delivery'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { botHomeRootOf, nameNewHome } from './bot-home-chat-name'

/** The refusals the composer's picker also gives for a switch it cannot make. */
const isSwitchRefusal = (refusal: AgentSessionWireRefusal): boolean => {
  const details: Record<string, unknown> = { ...refusal.details }
  return details.reason === 'pickDropsApprovals' || details.reason === 'pickUnavailable'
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
    await carryQueuedMessages(host, replaced, sessionId)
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
    const existingHomeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
    if (
      existingHomeRoots.has(nextRoot) ||
      isBotGroupMemberSession(nextSessionId) ||
      isBotGroupMemberSession(nextRoot) ||
      deps.isThreadLinked?.(nextSessionId) === true ||
      (nextRoot !== nextSessionId && deps.isThreadLinked?.(nextRoot) === true) ||
      (deps.homeOfChat && botHomeKey(deps.homeOfChat(bot, nextSessionId)) !== botHomeKey(of))
    ) {
      return null
    }
    const nextRecord = host.deps.store.getConversation(nextSessionId)
    if (
      !nextRecord ||
      host.deps.store.isSessionUnreadable?.(nextSessionId) ||
      host.deps.store.isSessionInBackground?.(nextSessionId) ||
      !host.isSessionTabVisible(nextSessionId) ||
      !botOfHomeWorkspace([bot], nextRecord.location.workspaceId)
    ) {
      return null
    }
    if (of === 'owner' ? !isBotAgent(nextRecord.provider) : nextRecord.provider !== bot.agent) {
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

  /** The agent a kept Home is owed a switch to: its next send carries it, as the composer's picker does. */
  const owedSwitch = (host: BotChatHost, bot: Bot, of: BotHomeOf): StructuredAgentId | null => {
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    return record && botHomeAgent(bot, of) !== bot.agent && record.provider !== bot.agent
      ? bot.agent
      : null
  }

  /** Records the agent a Home now belongs to, once its switch was admitted. */
  const recordSwitch = (bot: Bot, of: BotHomeOf, sessionId: string): Promise<unknown> =>
    deps.bots
      .setHome(bot.id, of, { sessionId, agent: bot.agent })
      .catch((error: unknown) =>
        console.warn('[bots] the agent a Home Chat was switched to was not recorded:', error)
      )

  /** Judged by the agent the Home belongs to, not the CLI it runs, so an in-chat switch keeps it; a
   *  Home owed a switch is kept too, and moves to the agent on its next send. */
  const open = (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> | string => {
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    if (!record) {
      return replace(host, bot, of)
    }
    if (botHomeAgent(bot, of) === bot.agent || owedSwitch(host, bot, of)) {
      return record.sessionId
    }
    return recordSwitch(bot, of, record.sessionId).then(() => record.sessionId)
  }

  /** Into the person's Home, moving it to the bot's agent with the send when it is owed that switch.
   *  A switch the chat refuses (the agent missing on its host, or unable to ask approvals) falls back to
   *  a new Home on the agent. */
  const deliverToHome = async (
    host: BotChatHost,
    bot: Bot,
    turnHost: StructuredAgentTurnHost,
    of: BotHomeOf,
    text: string,
    from?: BotChatSender,
    run?: BotRunFields,
    /** A chat the caller already chose: it is sent into as it is. */
    chosen?: string
  ): Promise<Delivered> => {
    if (chosen) {
      return deliver(host, turnHost, bot.id, chosen, text, from, run)
    }
    const sessionId = await open(host, bot, of)
    const agent = owedSwitch(host, bot, of)
    if (!agent) {
      return deliver(host, turnHost, bot.id, sessionId, text, from, run)
    }
    const targetSelection = {
      agent,
      ...(bot.permissionMode && { permissionMode: bot.permissionMode })
    }
    const sent = await deliver(host, turnHost, bot.id, sessionId, text, from, run, targetSelection)
    if (sent.outcome.kind !== 'refused') {
      await recordSwitch(bot, of, sessionId)
    } else if (isSwitchRefusal(sent.outcome.refusal)) {
      const fresh = await replace(host, bot, of)
      return deliver(host, turnHost, bot.id, fresh, text, from, run)
    }
    return sent
  }

  return { replace, adopt, open, deliverToHome }
}
