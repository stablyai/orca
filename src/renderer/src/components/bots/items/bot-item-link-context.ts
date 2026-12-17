import { createContext, useCallback, useContext, useMemo } from 'react'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { NativeChatWebLinkSource } from '../../native-chat/links/actions/use-native-chat-link-actions'
import type { AppState } from '@/store/types'
import { useBotGroupFileContexts } from '../BotGroupTranscriptOwner'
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

/** Set by a group's Items panel, so its items' files open in the group, not each bot's own workspace. */
export const BotItemGroupRoomContext = createContext<Pick<
  BotGroup,
  'id' | 'hostId' | 'folderWorkspaceId'
> | null>(null)

function useFocusedTabId(folderWorkspaceId: string | undefined): string {
  return useAppStore((state) =>
    folderWorkspaceId
      ? (selectFocusedTab(state, folderWorkspaceKey(folderWorkspaceId))?.id ?? '')
      : ''
  )
}

/** The item view has no tab of its own, so opens place beside the focused tab of the group it
 *  shows in, else the bot's workspace. A member on another host keeps its own. */
export function useBotItemViewFileContext(bot: Bot) {
  const room = useContext(BotItemGroupRoomContext)
  const members = useMemo(() => (room ? [bot] : []), [room, bot])
  const roomTabId = useFocusedTabId(room?.folderWorkspaceId)
  const inRoom = useBotGroupFileContexts(members, room ?? undefined, roomTabId).get(bot.id)
  const own = useBotItemFileContext(bot, useFocusedTabId(bot.folderWorkspaceId))
  return inRoom ?? own
}
