import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotDeepLink, BotDeepLinkOutcome } from '../../../shared/bot-deep-link'
import {
  findLink,
  type ExternalConversationLinkStore
} from '../../external-conversations/external-conversation-links'

/**
 * A bare link opens the bot's Home, an item link that item and a conversation its chat's tab, all in
 * the renderer. A
 * thread this computer doesn't have goes to the renderer too: the bot may be a paired server's.
 */
export async function openBotDeepLink(
  store: ExternalConversationLinkStore,
  link: BotDeepLink,
  runtime: OrcaRuntimeService | null
): Promise<BotDeepLinkOutcome> {
  // The item is the target; its thread only told older apps where to go instead.
  if (link.botItem !== undefined) {
    return { kind: 'bot-item', botId: link.botId, botItem: link.botItem }
  }
  if (!link.conversation) {
    return { kind: 'home', botId: link.botId }
  }
  const linked = findLink(store, link.conversation)
  if (
    !linked ||
    (link.sessionId && !linked.link.bot) ||
    (linked.link.bot && linked.link.bot.botId !== link.botId)
  ) {
    return { kind: 'home', botId: link.botId, conversation: link.conversation }
  }
  let workspaceId = linked.workspace.worktreeId
  let sessionId = linked.link.sessionId
  const targetSessionId = link.sessionId
  if (targetSessionId && targetSessionId !== sessionId && linked.link.bot && runtime) {
    const workerWorktreeId = await import('./bot-deep-link-worker-lookup')
      .then(({ resolveLocalConnectorWorkerWorktree }) =>
        resolveLocalConnectorWorkerWorktree(runtime, sessionId, targetSessionId)
      )
      .catch(() => null)
    if (workerWorktreeId) {
      workspaceId = workerWorktreeId
      sessionId = targetSessionId
    }
  }
  return {
    kind: 'chat',
    workspaceId,
    sessionId,
    ...(link.itemId && link.sessionId === sessionId ? { itemId: link.itemId } : {})
  }
}
