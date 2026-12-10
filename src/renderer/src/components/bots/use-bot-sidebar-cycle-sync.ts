import { useLayoutEffect } from 'react'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { setBotSidebarCycleEntries } from './bot-sidebar-cycle-entries'
import { useSidebarKeyboardPreviewIdentity } from '../sidebar/worktree-list/navigation/sidebar-keyboard-preview'

type CycleEntry = BotSidebarEntry<{ hostId: ExecutionHostId }, BotGroup, FolderWorkspace>

/** Resolves the active Bots workspace/group, honoring held-key keyboard cycling preview. */
export function useBotSidebarActiveSelection(groups: readonly BotGroup[]): {
  activeWorkspaceId: string | null
  activeGroupId: string | null
} {
  const storeActiveWorkspaceId = useAppStore((s) =>
    s.activeView === 'tasks' ||
    s.activeView === 'activity' ||
    selectActiveBotGroupRoomId(s) !== null
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  // A held cycle key previews the Bots row it would land on, as the Projects viewport does.
  const previewIdentity = useSidebarKeyboardPreviewIdentity()
  const activeWorkspaceId = previewIdentity?.worktreeId ?? storeActiveWorkspaceId
  const activeRoomId = useAppStore(selectActiveBotGroupRoomId)
  const activeGroupId =
    previewIdentity !== null || !activeRoomId
      ? null
      : (findBotGroupRoom(groups, activeRoomId)?.group.id ?? null)
  return { activeWorkspaceId, activeGroupId }
}

/** Keeps the Bots keyboard-cycling registry synced with the currently visible Bots list. */
export function useBotSidebarCycleSync(
  entries: readonly CycleEntry[],
  listShown: boolean,
  searchOpen: boolean
): void {
  useLayoutEffect(() => {
    setBotSidebarCycleEntries(listShown ? entries : [], { paused: searchOpen })
  }, [entries, listShown, searchOpen])
  useLayoutEffect(() => () => setBotSidebarCycleEntries([]), [])
}
