// A tab for one of a bot's chats in its home, shown without taking focus.
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Publishes `sessionId`'s tab in its workspace (the bot's home unless started elsewhere), without
 *  focus unless `activate`; publishing records it visible, so it lists under the bot and comes back after a restart. */
export function showBotSessionTab(
  runtime: Pick<OrcaRuntimeService, 'publishStructuredAgentSessionTab'>,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string,
  options?: string | { activate?: boolean; workspaceId?: string }
): Promise<void> {
  const workspaceId = typeof options === 'string' ? options : options?.workspaceId
  const activate =
    typeof options === 'object' && options !== null ? (options.activate ?? false) : false
  const targetWorkspaceId =
    workspaceId ??
    getStructuredAgentSessionHost()?.deps?.store.getConversation(sessionId)?.location.workspaceId ??
    folderWorkspaceKey(bot.folderWorkspaceId)
  return runtime.publishStructuredAgentSessionTab({
    workspaceId: targetWorkspaceId,
    sessionId,
    agent: bot.agent,
    activate
  })
}
