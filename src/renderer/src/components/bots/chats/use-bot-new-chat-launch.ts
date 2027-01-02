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

type BotNewChatLaunch = {
  /** A side chat with the agent on `agent`. */
  startSideChat: (agent: BotAgent, onOpened?: () => void) => void
}

/** Starts side chats from a workspace's + menu, whether picked from the list or the search. */
export function botNewChatLaunch(
  bot: Bot,
  workspaceId?: string,
  groupId?: string
): BotNewChatLaunch {
  const onError = (error: unknown): void => void toast.error(botErrorMessage(error))
  // Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet.
  const opened = (
    start: () => ReturnType<typeof startWorkspaceAgentSession>,
    resolved: ResolvedWorkspaceAction,
    onOpened?: () => void
  ): void => {
    if (resolved.isOwnWorkspace) {
      startAndOpenBotChat(resolved.agent, start, onError, onOpened)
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
      .then((active) => {
        if (active) {
          onOpened?.()
        }
      })
      .catch(onError)
  }
  return {
    startSideChat: (agent, onOpened) => {
      const resolved = resolveWorkspaceAction(bot, workspaceId)
      const params =
        resolved.isOwnWorkspace && resolved.workspaceId === workspaceId && groupId
          ? { agent, tabGroupId: groupId }
          : { agent }
      opened(
        () => startWorkspaceAgentSession(resolved.agent, params, resolved.workspaceId),
        resolved,
        onOpened
      )
    }
  }
}
