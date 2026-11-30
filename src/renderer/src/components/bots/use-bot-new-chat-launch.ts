import { toast } from 'sonner'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { Bot, BotAgent } from '../../../../shared/bot-types'
import { useConfirmNewHomeChat } from './bot-home-chat-confirm'
import { botErrorMessage } from './bot-presentation'
import { newWorkspaceHomeChat, startWorkspaceAgentSession } from './workspace-agent-actions'
import {
  requireWorkspaceAgentRpcTarget,
  resolveWorkspaceAgentForAction
} from './workspace-agent-resolution'

export type BotNewChatLaunch = {
  /** A side chat with the agent on `agent`. */
  startSideChat: (agent: BotAgent) => void
  /** A fresh Home Chat, once confirmed. */
  newHomeChat: () => Promise<void>
}

/** Starts chats from a workspace's + menu, whether picked from the list or the search. */
export function useBotNewChatLaunch(bot: Bot, workspaceId?: string): BotNewChatLaunch {
  const confirmNewHomeChat = useConfirmNewHomeChat()
  // Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet.
  const opened = (
    session: Promise<string>,
    resolved: ReturnType<typeof resolveWorkspaceAgentForAction>
  ): void => {
    void session
      .then((sessionId) =>
        activateAiVaultStructuredSession(
          { structuredSession: { workspaceId: resolved.workspaceId, sessionId } },
          undefined,
          resolved.teammateWorkspace ? requireWorkspaceAgentRpcTarget(resolved) : undefined
        )
      )
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  return {
    startSideChat: (agent) => {
      const resolved = resolveWorkspaceAgentForAction(bot, workspaceId)
      opened(startWorkspaceAgentSession(resolved.agent, { agent }, resolved.workspaceId), resolved)
    },
    newHomeChat: async () => {
      const resolved = resolveWorkspaceAgentForAction(bot, workspaceId)
      if (await confirmNewHomeChat(resolved.agent)) {
        opened(newWorkspaceHomeChat(resolved.agent, resolved.workspaceId), resolved)
      }
    }
  }
}
