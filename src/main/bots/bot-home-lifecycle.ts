// A person's Home Chat over its life: opened as it is while it runs the agent's own CLI, else replaced by
// a new one that takes over its queued messages and its Home name, demoting a non-empty previous Home to a Side Chat.
import { randomUUID } from 'node:crypto'
import { isBotAgent, type Bot } from '../../shared/bot-types'
import { botHome, botHomeOpenable, type BotHomeOf } from '../../shared/bots/bot-home-of'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { clearedInto } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { carryQueuedMessages } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import { hasOnlyBotHomeName, nameNewHome } from './bot-home-chat-name'

/** An untouched Home Chat (no turn, provider session, fork, /clear, or custom rename) retires instead
 *  of cluttering Side Chats with a blank row. */
export function isEmptyHomeChat(
  bot: Pick<Bot, 'shares'>,
  of: BotHomeOf,
  record: AgentSessionConversationView
): boolean {
  return (
    !record.lastTurn &&
    record.providerHandleChain.length === 0 &&
    !record.forkedFrom &&
    clearedInto(record) === null &&
    hasOnlyBotHomeName(bot, of, record)
  )
}

function liveLineageRecord(
  store: BotChatHost['deps']['store'],
  record: AgentSessionConversationView
): AgentSessionConversationView {
  let current = record
  const seen = new Set<string>([current.sessionId])
  for (
    let nextId = clearedInto(current);
    nextId && !seen.has(nextId);
    nextId = clearedInto(current)
  ) {
    seen.add(nextId)
    const next = store.getConversation(nextId)
    if (!next) {
      break
    }
    current = next
  }
  return current
}

export function botHomeLifecycle(
  deps: Pick<
    BotChatDependencies,
    | 'bots'
    | 'createChat'
    | 'showTab'
    | 'isTabActive'
    | 'activateTab'
    | 'syncVisibleTab'
    | 'closeChat'
    | 'handOverRuns'
    | 'dropUnreadMail'
  >
) {
  /** Retired or demoted first, so a failure restores the old tab and leaves the agent pointing at its old Home. */
  const replace = async (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> => {
    // A removed or declined teammate never gets a chat made for them.
    if (!botHomeOpenable(bot, of)) {
      throw new Error('bot_not_shared')
    }
    const replaced = botHome(bot, of)
    const oldRecord = replaced ? host.deps.store.getConversation(replaced) : null
    const hadOld = Boolean(replaced && oldRecord)
    const demoteOld = Boolean(hadOld && oldRecord && !isEmptyHomeChat(bot, of, oldRecord))
    // Read before the close, which makes another tab its workspace's active one.
    const wasActive =
      hadOld && replaced !== null && of === 'owner' && deps.isTabActive?.(bot, replaced) === true
    if (hadOld && replaced) {
      const closed = await deps.closeChat(replaced, demoteOld ? { keepTab: true } : undefined)
      if (!closed.stopped) {
        throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
      }
    }
    const sessionId = randomUUID()
    let saved: Bot
    try {
      await deps.createChat(bot, sessionId, of)
      // Saved before anything else can fail, so the agent never loses a Home it made.
      saved = await deps.bots.setHome(bot.id, of, sessionId)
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
    await nameNewHome(host, saved, of, sessionId, replaced, { keepReplacedTab: demoteOld })
    if (demoteOld && oldRecord && of === 'owner') {
      const liveOld = liveLineageRecord(host.deps.store, oldRecord)
      const demotedAgent = isBotAgent(liveOld.provider) ? liveOld.provider : saved.agent
      const demotedBot = demotedAgent === saved.agent ? saved : { ...saved, agent: demotedAgent }
      if (
        host.deps.store.isSessionTabVisible?.(liveOld.sessionId) !== true ||
        deps.syncVisibleTab?.(host, demotedBot, liveOld.sessionId) === false
      ) {
        await deps
          .showTab(demotedBot, liveOld.sessionId)
          .catch((error: unknown) =>
            console.warn('[bots] the demoted Home tab was not shown as a Side Chat:', error)
          )
      }
    }
    return sessionId
  }

  /** The current Home, or a new one when it is gone or runs another CLI than the agent's. */
  const open = (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> | string => {
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    return record?.provider === bot.agent ? record.sessionId : replace(host, bot, of)
  }

  return { replace, open }
}
