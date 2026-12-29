import { toast } from 'sonner'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { Bot, BotAgent } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { useConfirmNewHomeChat } from './bot-home-chat-confirm'
import { startAndOpenBotChat } from './bot-session-open'
import {
  newWorkspaceHomeChat,
  resolveWorkspaceAction,
  startWorkspaceAgentSession,
  type ResolvedWorkspaceAction
} from '../work/workspace-agent-target'

export type BotNewChatLaunch = {
  /** A side chat with the agent on `agent`. */
  startSideChat: (agent: BotAgent) => void
}

function openBotChat(
  start: () => Promise<string>,
  resolved: ResolvedWorkspaceAction,
  onError: (error: unknown) => void
): void {
  // Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet.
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

/** Starts side chats from a workspace's + menu, whether picked from the list or the search. */
export function botNewChatLaunch(bot: Bot, workspaceId?: string): BotNewChatLaunch {
  const onError = (error: unknown): void => void toast.error(botErrorMessage(error))
  return {
    startSideChat: (agent) => {
      const resolved = resolveWorkspaceAction(bot, workspaceId)
      openBotChat(
        () => startWorkspaceAgentSession(resolved.agent, { agent }, resolved.workspaceId),
        resolved,
        onError
      )
    }
  }
}

/** Starts a fresh Home Chat from a bot's Home, once confirmed. */
export function useNewBotHomeChat(bot: Bot, workspaceId?: string): () => Promise<void> {
  const confirmNewHomeChat = useConfirmNewHomeChat()
  const onError = (error: unknown): void => void toast.error(botErrorMessage(error))
  return async () => {
    const resolved = resolveWorkspaceAction(bot, workspaceId)
    if (!(await confirmNewHomeChat(resolved.agent))) {
      return
    }
    openBotChat(() => newWorkspaceHomeChat(resolved.agent, resolved.workspaceId), resolved, onError)
  }
}
