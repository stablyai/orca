import { useEffect } from 'react'
import { toast } from 'sonner'
import { openBotChat, openBotHomeTab } from '@/lib/bot-catalog'
import { useBotForWorkspace } from './bot-workspace'
import { botErrorMessage } from './bot-presentation'
import { readAgentSessionErrorRefusal } from '../../../../shared/agent-session/failures/agent-session-write-failure'
import { useAppStore } from '@/store'
import { botHomeMode } from '../../../../shared/bot-types'
import { isBotHomeTab, isLocalBotChatTab } from '../../../../shared/bots/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'

export function BotHomeChat({ workspaceId }: { workspaceId: string }): null {
  const bot = useBotForWorkspace(workspaceId)
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const agent = bot?.agent ?? null
  const mode = bot ? botHomeMode(bot) : null
  const uiHome = mode === 'ui'
  const cliHome = mode === 'cli'
  const local = hostId === 'local'
  const sessionId = local && uiHome ? (bot?.chatSessionId ?? null) : null
  const ready = useAppStore((state) => !local || state.workspaceSessionReady)
  const cliEmpty = useAppStore(
    (state) =>
      cliHome &&
      state.activeView === 'terminal' &&
      state.activeWorktreeId === workspaceId &&
      (state.tabsByWorktree[workspaceId]?.length ?? 0) === 0
  )
  const shown = useAppStore((state) => {
    if (!local || !uiHome) {
      return false
    }
    const hostlessAreLocal = hostlessChatsAreLocal(state, workspaceId)
    return (state.unifiedTabsByWorktree[workspaceId] ?? []).some(
      (tab) =>
        isLocalBotChatTab(tab, bot, hostlessAreLocal) &&
        isBotHomeTab(tab, bot) &&
        tab.agentSessionAgent === agent
    )
  })
  useEffect(() => {
    if (uiHome && botId && hostId && ready && !shown) {
      openBotChat({ hostId, id: botId }).catch((error: unknown) => {
        console.error('Failed to open the bot chat:', error)
        // A refused Home says why once per bot; a dropped call still retries quietly on the next change.
        if (readAgentSessionErrorRefusal(error)) {
          toast.error(botErrorMessage(error), { id: `bot-home-refused:${botId}` })
        }
      })
    }
  }, [uiHome, botId, hostId, agent, sessionId, ready, shown])
  useEffect(() => {
    if (cliEmpty && bot && ready) {
      void openBotHomeTab(bot).catch((error: unknown) => {
        console.error('Failed to open the bot CLI home:', error)
      })
    }
  }, [cliEmpty, bot, ready])
  return null
}
