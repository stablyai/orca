import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

/** A member's reply can mark a loaded room unread while its workspace is already on screen. */
export function useBotGroupRoomRead(group: BotGroup | undefined, isVisible: boolean): void {
  const workspaceId = group ? folderWorkspaceKey(group.folderWorkspaceId) : null
  const unread = useAppStoreFields(
    [
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'folderWorkspaces',
      'repos',
      'projectGroups'
    ],
    (state) =>
      Boolean(
        group &&
        state.activeWorktreeId === workspaceId &&
        state.activeWorkspaceExecutionHostId === group.hostId &&
        selectFolderWorkspaceOnHost(state, group.folderWorkspaceId, group.hostId)?.isUnread
      )
  )
  useEffect(() => {
    if (unread && isVisible && workspaceId !== null && isOrcaWindowForegroundFocused()) {
      appStoreActions.readOnScreenAttention(
        { workspaceIds: [workspaceId], targets: [] },
        { screenArrived: true }
      )
    }
  }, [unread, isVisible, workspaceId])
}
