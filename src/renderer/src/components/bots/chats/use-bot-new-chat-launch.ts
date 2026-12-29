import { toast } from 'sonner'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { useAppStore } from '@/store'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import { isBotAgent, type Bot, type BotAgent } from '../../../../../shared/bot-types'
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

/** New Agent for a team Member: a side chat with the bot, or why there is none here. False for others. */
export function startsMemberSideChat(workspaceId: string, agent: TuiAgent | null): boolean {
  const reason = workspaceMemberReason(useAppStore.getState(), workspaceId)
  const bot = reason && resolveWorkspaceAgent(readBots(), workspaceId)?.agent
  const chosen = agent ?? (bot ? bot.agent : null)
  if (bot && chosen && isBotAgent(chosen)) {
    botNewChatLaunch(bot, workspaceId).startSideChat(chosen)
  } else if (reason) {
    toast.error(reason)
  }
  return reason !== null
}

/** Starts side chats from a workspace's + menu, whether picked from the list or the search. */
export function botNewChatLaunch(bot: Bot, workspaceId?: string): BotNewChatLaunch {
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
        () => startWorkspaceAgentSession(resolved.agent, { agent }, resolved.workspaceId),
        resolved
      )
    }
  }
}
