import { useBotForChatTab } from '@/components/bots/bot-workspace'
import type { WorkspaceTabPaletteSearchResult } from '@/lib/workspace/search/tabs/workspace-tab-palette-results'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { isBotHomeTab } from '../../../../../shared/bots/bot-home-tab'

/** The bot whose own chat this row is; null for worker chats, files and plain shells. */
export function usePaletteBotChat(result: WorkspaceTabPaletteSearchResult): Bot | null {
  const bot = useBotForChatTab(result.worktreeId, result.executionHostId)
  const isChat =
    result.contentType === 'agent-session' ||
    (result.contentType === 'terminal' && result.occupantAgent !== null)
  const dispatched = useAppStoreFields(
    ['runtimeAgentOrchestrationByPaneKey', 'remoteAgentOrchestrationByHost'],
    (state) => {
      if (!bot || !isChat) {
        return false
      }
      const contexts = [
        state.runtimeAgentOrchestrationByPaneKey,
        state.remoteAgentOrchestrationByHost?.[result.executionHostId ?? bot.hostId]
      ]
      return contexts.some((byPaneKey) =>
        Object.keys(byPaneKey ?? {}).some((paneKey) =>
          result.contentType === 'agent-session'
            ? paneKey === chatPaneKey(result.entityId)
            : parseAgentStatusPaneIdentity(paneKey)?.tabId === result.entityId
        )
      )
    }
  )
  // Home stays the bot's chat even while it holds a task.
  const home = isBotHomeTab(
    {
      contentType: result.contentType,
      entityId: result.entityId,
      worktreeId: result.worktreeId
    },
    bot
  )
  return bot && isChat && (home || !dispatched) ? bot : null
}
