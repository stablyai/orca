import { toast } from 'sonner'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { Bot, BotAgent } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { startAndOpenBotChat } from './bot-session-open'
import {
  resolveWorkspaceAction,
  startWorkspaceAgentSession,
  type ResolvedWorkspaceAction
} from '../work/workspace-agent-target'

export type BotNewChatLaunch = {
  /** A side chat with the agent on `agent`. */
  startSideChat: (agent: BotAgent) => void
}

/** Starts side chats from a workspace's + menu, whether picked from the list or the search. */
export function useBotNewChatLaunch(
  bot: Bot,
  workspaceId?: string,
  groupId?: string
): BotNewChatLaunch {
  const onError = (error: unknown): void => void toast.error(botErrorMessage(error))
  // Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet.
  const opened = (start: () => Promise<string>, resolved: ResolvedWorkspaceAction): void => {
    if (resolved.isOwnWorkspace) {
      startAndOpenBotChat(resolved.agent, start, onError)
      return
    }
    void start()
      .then((sessionId) =>
        activateAiVaultStructuredSession(
          { structuredSession: { workspaceId: resolved.workspaceId, sessionId } },
          undefined,
          resolved.activationTarget
        )
      )
      .catch(onError)
  }
  return {
    startSideChat: (agent) => {
      const resolved = resolveWorkspaceAction(bot, workspaceId)
      opened(
        () =>
          startWorkspaceAgentSession(
            resolved.agent,
            {
              agent,
              ...(resolved.isOwnWorkspace && groupId ? { tabPlacement: { groupId } } : {})
            },
            resolved.workspaceId
          ),
        resolved
      )
    }
  }
}
