import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { Bot, BotAgent } from '#shared/bot-types'
import { useConfirmNewHomeChat } from '../home-chat/bot-new-home-chat-confirm'
import { botErrorMessage } from '../core/bot-presentation'
import { startAndOpenBotChat } from './bot-session-open'
import {
  HomeChatHostUpdateRequired,
  newWorkspaceHomeChat,
  resolveWorkspaceAction,
  startWorkspaceAgentSession,
  type ResolvedWorkspaceAction
} from '../work/workspace-agent-target'

export type BotNewChatLaunch = {
  /** A side chat with the agent on `agent`. */
  startSideChat: (agent: BotAgent) => void
  /** A fresh Home Chat, once confirmed. */
  newHomeChat: () => Promise<void>
}

/** Starts chats from a workspace's + menu, whether picked from the list or the search. */
export function useBotNewChatLaunch(bot: Bot, workspaceId?: string): BotNewChatLaunch {
  const t = useTranslate()
  const confirmNewHomeChat = useConfirmNewHomeChat()
  const onError = (error: unknown): void =>
    void toast.error(
      error instanceof Error && error.message === 'bot_home_changed'
        ? t('bots.newHomeChat.changed', 'The Home Chat changed. Open the menu and try again.')
        : error instanceof HomeChatHostUpdateRequired
          ? error.message
          : botErrorMessage(error)
    )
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
  const resetHome = (resolved: ResolvedWorkspaceAction, resumeFinalization?: true): void => {
    opened(async () => {
      const { sessionId, finalizationPending, queueRetained } = await newWorkspaceHomeChat(
        resolved,
        resumeFinalization
      )
      if (finalizationPending) {
        toast.warning(
          t(
            'bots.newHomeChat.finalizationPending',
            'The new Home Chat is ready. The handoff from the previous chat is still pending.'
          ),
          {
            action: {
              label: t('bots.newHomeChat.retryHandoff', 'Retry handoff'),
              onClick: () => resetHome({ ...resolved, homeSessionId: sessionId }, true)
            }
          }
        )
      }
      if (queueRetained) {
        toast.warning(
          t('bots.newHomeChat.queueRetained', 'Some queued messages stayed in the previous chat.')
        )
      }
      return sessionId
    }, resolved)
  }
  return {
    startSideChat: (agent) => {
      const resolved = resolveWorkspaceAction(bot, workspaceId)
      opened(
        () => startWorkspaceAgentSession(resolved.agent, { agent }, resolved.workspaceId),
        resolved
      )
    },
    newHomeChat: async () => {
      const resolved = resolveWorkspaceAction(bot, workspaceId)
      if (await confirmNewHomeChat(resolved.agent.name)) {
        resetHome(resolved)
      }
    }
  }
}
