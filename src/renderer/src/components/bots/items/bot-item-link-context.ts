import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { NativeChatWebLinkSource } from '../../native-chat/links/actions/use-native-chat-link-actions'
import type { AppState } from '@/store/types'
import { useBotItemFileContext } from './BotItemLinks'

/** An Item's web links open beside the workspace on screen when it runs on the bot's host;
 *  otherwise (another view, or another host's browser) they open from the bot's own folder. */
export function resolveBotItemWebLinkSource(
  state: AppState,
  botHostId: ExecutionHostId
): NativeChatWebLinkSource | null {
  const worktreeId = state.activeWorktreeId
  if (
    state.activeView !== 'terminal' ||
    !worktreeId ||
    getKnownExecutionHostIdForWorktree(state, worktreeId) !== botHostId
  ) {
    return null
  }
  return { worktreeId, sourceTabId: selectFocusedTab(state, worktreeId)?.id }
}

export function useBotItemWebLinkSource(hostId: ExecutionHostId) {
  return useCallback((state: AppState) => resolveBotItemWebLinkSource(state, hostId), [hostId])
}

/** The item view has no tab of its own, so opens place beside the bot workspace's focused tab. */
export function useBotItemViewFileContext(bot: Bot) {
  const sourceTabId = useAppStore(
    (state) => selectFocusedTab(state, folderWorkspaceKey(bot.folderWorkspaceId))?.id ?? ''
  )
  return useBotItemFileContext(bot, sourceTabId)
}
