import { toast } from 'sonner'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { Bot, BotAgent } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { startAndOpenBotChat } from './bot-session-open'
import { resolveWorkspaceAction, startWorkspaceAgentSession } from '../work/workspace-agent-target'

export type BotNewChatLaunch = {
  /** A side chat with the agent on `agent`. */
  startSideChat: (agent: BotAgent) => void
}

/** Starts a side chat with `bot` (on `agent`, or the bot's configured agent when omitted). */
export function startBotSideChat(
  bot: Bot,
  workspaceId?: string,
  agent?: BotAgent,
  groupId?: string
): void {
  const onError = (error: unknown): void => void toast.error(botErrorMessage(error))
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  const params = {
    ...(agent ? { agent } : {}),
    ...(resolved.isOwnWorkspace && resolved.workspaceId === workspaceId && groupId
      ? { tabGroupId: groupId }
      : {})
  }
  const start = () => startWorkspaceAgentSession(resolved.agent, params, resolved.workspaceId)
  // Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet.
  if (resolved.isOwnWorkspace) {
    startAndOpenBotChat(resolved.agent, start, onError)
    return
  }
  void start()
    .then(({ sessionId }) =>
      activateAiVaultStructuredSession(
        { structuredSession: { workspaceId: resolved.workspaceId, sessionId } },
        undefined,
        resolved.activationTarget
      )
    )
    .catch(onError)
}

/** Starts side chats from a workspace's + menu, whether picked from the list or the search. */
export function botNewChatLaunch(
  bot: Bot,
  workspaceId?: string,
  groupId?: string
): BotNewChatLaunch {
  return {
    startSideChat: (agent) => startBotSideChat(bot, workspaceId, agent, groupId)
  }
}
