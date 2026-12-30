import { openAfterChatRequest } from '@/lib/agent-session/open/chat-open-intent'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { BotRpcResults } from '#shared/rpc-contract/bots-rpc-results'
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
}

type StartedChat = string | BotRpcResults['bots.session.start']

/** Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet. */
const chatOpener =
  (onError: (error: unknown) => void) =>
  (start: () => Promise<StartedChat>, resolved: ResolvedWorkspaceAction): void => {
    if (resolved.isOwnWorkspace) {
      startAndOpenBotChat(resolved.agent, start, onError)
      return
    }
    void openAfterChatRequest(start, (started) =>
      activateAiVaultStructuredSession(
        {
          structuredSession: {
            workspaceId: resolved.workspaceId,
            sessionId: typeof started === 'string' ? started : started.sessionId
          }
        },
        undefined,
        resolved.activationTarget
      )
    ).catch(onError)
  }

/** Starts side chats from a workspace's + menu, whether picked from the list or the search. */
export function botNewChatLaunch(
  bot: Bot,
  workspaceId?: string,
  groupId?: string
): BotNewChatLaunch {
  const opened = chatOpener((error) => void toast.error(botErrorMessage(error)))
  return {
    startSideChat: (agent) => {
      const resolved = resolveWorkspaceAction(bot, workspaceId)
      const params =
        resolved.isOwnWorkspace && resolved.workspaceId === workspaceId && groupId
          ? { agent, tabGroupId: groupId }
          : { agent }
      opened(
        () => startWorkspaceAgentSession(resolved.agent, params, resolved.workspaceId),
        resolved
      )
    }
  }
}

/** Starts chats from a workspace's + menu, whether picked from the list or the search. */
export function useBotNewChatLaunch(
  bot: Bot,
  workspaceId?: string,
  groupId?: string
): BotNewChatLaunch & { newHomeChat: () => Promise<void> } {
  const t = useTranslate()
  const confirmNewHomeChat = useConfirmNewHomeChat()
  const onError = (error: unknown): void => {
    if (error instanceof Error && error.message === 'bot_home_changed') {
      toast.error(
        t('bots.newHomeChat.changed', 'The Home Chat changed. Open the menu and try again.')
      )
    } else if (error instanceof Error && error.message === 'bot_home_handoff_not_found') {
      toast.error(
        t(
          'bots.newHomeChat.handoffNotFound',
          'Orca could not find that handoff. Check the previous chat in history for messages that stayed there.'
        )
      )
    } else {
      toast.error(
        error instanceof HomeChatHostUpdateRequired ? error.message : botErrorMessage(error)
      )
    }
  }
  const opened = chatOpener(onError)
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
      const params =
        resolved.isOwnWorkspace && resolved.workspaceId === workspaceId && groupId
          ? { agent, tabGroupId: groupId }
          : { agent }
      opened(
        () => startWorkspaceAgentSession(resolved.agent, params, resolved.workspaceId),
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
