import { useRef } from 'react'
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
): Promise<void> {
  // Opens the tab here as well as on the host, refreshing the tab list if it has not arrived yet.
  if (resolved.isOwnWorkspace) {
    return startAndOpenBotChat(resolved.agent, start, onError)
  }
  return start()
    .then(async (sessionId) => {
      await activateAiVaultStructuredSession(
        { structuredSession: { workspaceId: resolved.workspaceId, sessionId } },
        undefined,
        resolved.activationTarget
      )
    })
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

type NewBotHomeChatArgs = {
  bot: Bot
  workspaceId?: string
  confirmNewHomeChat: (bot: Pick<Bot, 'name'>) => Promise<boolean>
  onError: (error: unknown) => void
  inFlight: { current: boolean }
}

// Outside the hook: React Compiler does not support try/finally in a component or hook.
async function newBotHomeChatOnce(args: NewBotHomeChatArgs): Promise<void> {
  // A second click while a reset is in flight would retire the first replacement Home.
  if (args.inFlight.current) {
    return
  }
  args.inFlight.current = true
  try {
    const resolved = resolveWorkspaceAction(args.bot, args.workspaceId)
    if (!(await args.confirmNewHomeChat(resolved.agent))) {
      return
    }
    await openBotChat(
      () => newWorkspaceHomeChat(resolved.agent, resolved.workspaceId),
      resolved,
      args.onError
    )
  } finally {
    args.inFlight.current = false
  }
}

/** Starts a fresh Home Chat from a bot's Home, once confirmed. */
export function useNewBotHomeChat(bot: Bot, workspaceId?: string): () => Promise<void> {
  const confirmNewHomeChat = useConfirmNewHomeChat()
  const onError = (error: unknown): void => void toast.error(botErrorMessage(error))
  const inFlight = useRef(false)
  return () => newBotHomeChatOnce({ bot, workspaceId, confirmNewHomeChat, onError, inFlight })
}
