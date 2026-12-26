import type { Bot } from '../../../../shared/bot-types'
import type { BotOpenTarget } from '../../../../shared/window-ownership/bot-open-request'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { openBotChatTab } from '../../components/bots/chats/bot-session-open'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store'

export async function confirmRoutedBotChat(
  bot: Bot,
  home: string,
  target: Extract<BotOpenTarget, { kind: 'chat' }>,
  signal?: AbortSignal
): Promise<boolean> {
  const tabId = structuredAgentSessionTabId(target.sessionId)
  const ownsTab = () => isTabOwnedByThisWindow(home, tabId, bot.hostId)
  if (!ownsTab() || signal?.aborted) {
    return false
  }
  const opened = await runFromOwnerRouting(() =>
    openBotChatTab(bot, target.sessionId, undefined, signal)
  )
  const state = useAppStore.getState()
  return (
    opened &&
    !signal?.aborted &&
    ownsTab() &&
    selectWorkspaceShown(state, home) &&
    selectFocusedChatTab(state, home)?.entityId === target.sessionId
  )
}
