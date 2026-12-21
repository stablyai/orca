import { openBotGroupRoom } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { readHostBots } from '@/lib/bot-catalog'
import { readBotHostListed } from '@/lib/bot-catalog-snapshot'
import {
  readBotGroupHostListed,
  readBotGroupsOnHost,
  subscribeToBotGroupChanges
} from '@/lib/bot-group-catalog-snapshot'
import { isBotHostDown } from '@/lib/bot-host-views'
import {
  isWorkspaceOwnedByThisWindow,
  splitWindowsElsewhere
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

let cancelPendingOpen: (() => void) | null = null

/**
 * Open a moved-in group's room once when it arrives without a room tab, aborting if the user
 * leaves the workspace before catalogs or folder fetches settle.
 */
export function openMovedInBotGroupOnce(
  workspaceKey: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): () => void {
  cancelPendingOpen?.()
  cancelPendingOpen = null
  if (isPersonWorkspaceKey(workspaceKey) || isBotHostDown(hostId)) {
    return () => {}
  }

  const isStillActive = (): boolean => {
    const state = useAppStore.getState()
    return (
      state.activeWorktreeId === workspaceKey &&
      (state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) === hostId &&
      isWorkspaceOwnedByThisWindow(workspaceKey, hostId)
    )
  }

  const hasRoom = (): boolean =>
    (useAppStore.getState().unifiedTabsByWorktree[workspaceKey] ?? []).some(
      (tab) => tab.contentType === 'room'
    ) || splitWindowsElsewhere(workspaceKey, hostId).length > 0

  if (!isStillActive() || hasRoom()) {
    return () => {}
  }

  const controller = new AbortController()
  let unsubGroups: (() => void) | null = null
  let unsubStore: (() => void) | null = null
  let done = false

  const cleanup = (): void => {
    if (done) {
      return
    }
    done = true
    unsubGroups?.()
    unsubGroups = null
    unsubStore?.()
    unsubStore = null
    if (!controller.signal.aborted) {
      controller.abort()
    }
    if (cancelPendingOpen === cleanup) {
      cancelPendingOpen = null
    }
  }
  cancelPendingOpen = cleanup

  unsubStore = subscribeAppStoreKeys(['activeWorktreeId', 'activeWorkspaceExecutionHostId'], () => {
    if (!isStillActive()) {
      cleanup()
    }
  })

  const tryOpen = (): void => {
    if (done || !isStillActive() || hasRoom()) {
      cleanup()
      return
    }
    if (botOfHomeWorkspace(readHostBots(hostId), workspaceKey)) {
      cleanup()
      return
    }
    const group = botOfHomeWorkspace(readBotGroupsOnHost(hostId) ?? [], workspaceKey)
    if (group) {
      unsubGroups?.()
      unsubGroups = null
      void openBotGroupRoom(
        group,
        group.id,
        botGroupRoomLabel(group, undefined),
        isStillActive,
        controller.signal
      )
        .catch((error: unknown) => {
          console.error('Failed to open the moved-in bot group room:', error)
        })
        .finally(cleanup)
      return
    }
    if (readBotHostListed(hostId) && readBotGroupHostListed(hostId)) {
      cleanup()
    }
  }

  unsubGroups = subscribeToBotGroupChanges(tryOpen)
  tryOpen()
  return cleanup
}
