// A person's Home Chat over its life: opened as it is while it runs the agent's own CLI, else replaced by
// a new one that takes over its queued messages and its Home name.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import { botHome, botHomeOpenable, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { carryQueuedMessages } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import { nameNewHome } from './bot-home-chat-name'
import {
  matchesBotSessionTarget,
  validateBotSessionTarget,
  type BotSessionTarget
} from './bot-session-target'

export function botHomeLifecycle(
  deps: Pick<
    BotChatDependencies,
    | 'bots'
    | 'createChat'
    | 'closeChat'
    | 'dropUnreadMail'
    | 'preflightTarget'
    | 'resolveWorkspaceId'
    | 'resolveWorkspaceTarget'
  >
) {
  /** Retired first after target admission succeeds, so a failure leaves the agent pointing at its old Home for the retry. */
  const replace = async (
    host: BotChatHost,
    bot: Bot,
    of: BotHomeOf,
    target?: BotSessionTarget
  ): Promise<string> => {
    // A removed or declined teammate never gets a chat made for them.
    if (!botHomeOpenable(bot, of)) {
      throw new Error('bot_not_shared')
    }
    validateBotSessionTarget(bot, target, { allBots: deps.bots.list() })
    await deps.preflightTarget?.(bot, target)
    const replaced = botHome(bot, of)
    if (replaced && host.deps.store.getConversation(replaced)) {
      const closed = await deps.closeChat(replaced)
      if (!closed.stopped) {
        throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
      }
    }
    const sessionId = randomUUID()
    await deps.createChat(bot, sessionId, of, target)
    // Saved before anything else can fail, so the agent never loses a Home it made.
    const saved = await deps.bots.setHome(bot.id, of, sessionId)
    await carryQueuedMessages(host, replaced, sessionId)
    await deps.dropUnreadMail(bot, replaced)
    await nameNewHome(host, saved, of, sessionId, replaced)
    return sessionId
  }

  /** The current Home, or a new one when it is gone or runs another CLI than the agent's. */
  const open = async (
    host: BotChatHost,
    bot: Bot,
    of: BotHomeOf,
    target?: BotSessionTarget
  ): Promise<string> => {
    const allBots = deps.bots.list()
    const hasExplicitTarget =
      target !== undefined &&
      (target.worktree !== undefined || target.workingDirectory !== undefined)
    let resolvedWorkspaceId: string | undefined
    let resolvedWorkspacePath: string | undefined
    if (hasExplicitTarget) {
      const prelim = validateBotSessionTarget(bot, target, { allBots })
      const resolvedTarget = await deps.resolveWorkspaceTarget?.(prelim.worktree)
      resolvedWorkspaceId = resolvedTarget?.id ?? (await deps.resolveWorkspaceId?.(prelim.worktree))
      resolvedWorkspacePath = resolvedTarget?.path
      validateBotSessionTarget(bot, target, {
        allBots,
        ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {}),
        ...(resolvedWorkspacePath ? { resolvedWorkspacePath } : {})
      })
    }
    const home = botHome(bot, of)
    const record = home ? host.deps.store.getConversation(home) : null
    if (
      record &&
      hasExplicitTarget &&
      !matchesBotSessionTarget(record, bot, target, {
        allBots,
        ...(resolvedWorkspaceId ? { resolvedWorkspaceId } : {}),
        ...(resolvedWorkspacePath ? { resolvedWorkspacePath } : {}),
        ignoreProvider: true
      })
    ) {
      throw new Error('bot_chat_target_conflict')
    }
    return record?.provider === bot.agent && (!record.botId || record.botId === bot.id)
      ? record.sessionId
      : replace(host, bot, of, target)
  }

  return { replace, open }
}
