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
import { botOfHomeWorkspace } from '../../../../shared/bots/workspaces/bot-homes'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

let cancelPendingOpen: (() => void) | null = null

/**
 * Open a moved-in group's room once when it arrives without a room tab, waiting for selection
 * and aborting if the user leaves the workspace before catalogs or fetches settle.
 */
export function openMovedInBotGroupOnce(
  workspaceKey: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): void {
  cancelPendingOpen?.()
  cancelPendingOpen = null
  if (isBotHostDown(hostId) || !isWorkspaceOwnedByThisWindow(workspaceKey, hostId)) {
    return
  }

  const isSelected = (): boolean => {
    const state = useAppStore.getState()
    return (
      state.activeWorktreeId === workspaceKey &&
      (state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) === hostId &&
      isWorkspaceOwnedByThisWindow(workspaceKey, hostId)
    )
  }

  // A brand-new bot window may receive the move-in signal before session/folder hydration activates its claim.
  const isWaitingForInitialActivation = (): boolean => {
    const state = useAppStore.getState()
    return (
      (!state.workspaceSessionReady || state.activeWorktreeId === null) &&
      isWorkspaceOwnedByThisWindow(workspaceKey, hostId)
    )
  }

  /** `opening` leaves out the room this is opening itself, whose own tab is no reason to stop. */
  const hasRoom = (opening?: string): boolean =>
    (useAppStore.getState().unifiedTabsByWorktree[workspaceKey] ?? []).some(
      (tab) => tab.contentType === 'room' && tab.entityId !== opening
    ) || splitWindowsElsewhere(workspaceKey, hostId).some((split) => split.mayHaveRoom)

  if (!isSelected() && !isWaitingForInitialActivation()) {
    return
  }
  if (useAppStore.getState().workspaceSessionReady && hasRoom()) {
    return
  }

  const controller = new AbortController()
  let unsubGroups: (() => void) | null = null
  let unsubStore: (() => void) | null = null
  let opened = false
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

  const tryOpen = (): void => {
    if (done || opened) {
      return
    }
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady || !isSelected()) {
      if (!isWaitingForInitialActivation()) {
        cleanup()
      }
      return
    }
    if (hasRoom() || botOfHomeWorkspace(readHostBots(hostId), workspaceKey)) {
      cleanup()
      return
    }
    const group = botOfHomeWorkspace(readBotGroupsOnHost(hostId) ?? [], workspaceKey)
    if (group) {
      opened = true
      unsubGroups?.()
      unsubGroups = null
      void openBotGroupRoom(
        group,
        group.id,
        botGroupRoomLabel(group, undefined),
        // A room someone opened meanwhile is the one they want.
        () => isSelected() && !hasRoom(group.id),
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

  unsubStore = subscribeAppStoreKeys(
    ['workspaceSessionReady', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    () => {
      if (opened) {
        if (!isSelected()) {
          cleanup()
        }
        return
      }
      tryOpen()
    }
  )
  unsubGroups = subscribeToBotGroupChanges(tryOpen)
  tryOpen()
}
