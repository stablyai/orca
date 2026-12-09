// A person's Home Chat over its life: opened as it is while it runs the agent's own CLI, else replaced by
// a new one that takes over its queued messages and its Home name.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import { botHome, botHomeOpenable, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { carryQueuedMessages } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import { nameNewHome } from './bot-home-chat-name'

export function botHomeLifecycle(
  deps: Pick<
    BotChatDependencies,
    | 'replacementVisibility'
    | 'replacementSource'
    | 'bots'
    | 'createChat'
    | 'showTab'
    | 'isTabActive'
    | 'activateTab'
    | 'closeChat'
    | 'handOverRuns'
    | 'dropUnreadMail'
  >
) {
  /** Retired first, so a failure restores the old tab and leaves the agent pointing at its old Home. */
  const replace = async (host: BotChatHost, bot: Bot, of: BotHomeOf): Promise<string> => {
    // A removed or declined teammate never gets a chat made for them.
    if (!botHomeOpenable(bot, of)) {
      throw new Error('bot_not_shared')
    }
    const replaced = deps.replacementSource?.() ?? botHome(bot, of)
    const wasVisible = Boolean(replaced && host.deps.store.isSessionTabVisible?.(replaced))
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
      saved = await deps.bots.setHome(bot.id, of, sessionId)
    } catch (error) {
      if (
        hadOld &&
        replaced &&
        of === 'owner' &&
        (deps.replacementVisibility !== 'preserve' || wasVisible)
      ) {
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
    await nameNewHome(
      host,
      saved,
      of,
      sessionId,
      replaced,
      deps.replacementVisibility === 'preserve'
    )
    if (deps.replacementVisibility === 'preserve' && wasVisible) {
      await deps
        .showTab(saved, sessionId)
        .catch((error: unknown) => console.warn('[bots] new Home tab publication failed:', error))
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
