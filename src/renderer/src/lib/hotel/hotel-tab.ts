// One Hotel tab per workspace; the workspace hosts it, the office it shows is global.

import { useAppStore } from '@/store/index'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { runtimeEnvironmentIdUnlessTwin } from '../workspace/ownership/resolve-owner'
import { noteDesktopCreatedServerTab } from '../../store/workspace-layout/frames/desktop-created-server-tabs'

// Why English: tab labels persist in session state that older builds and remote clients read verbatim.
export const HOTEL_DEFAULT_TAB_LABEL = 'Hotel'

export function getHotelTabForWorktree(worktreeId: string): { id: string; groupId: string } | null {
  const tab = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.contentType === 'hotel'
  )
  return tab ? { id: tab.id, groupId: tab.groupId } : null
}

/** Show a Hotel tab the way every tab is activated: its group's active tab moves to it, so the tab
 *  strip's highlight and the shown tab agree. */
export function surfaceHotelTab(worktreeId: string, tabId: string): void {
  const store = useAppStore.getState()
  store.activateTab(tabId)
  store.setActiveTabType('hotel', worktreeId)
  const groupId = store.getTab(tabId)?.groupId
  if (groupId) {
    store.focusGroup(worktreeId, groupId)
  }
}

/** Focus the workspace's Hotel tab, opening it in `targetGroupId` when it has none. */
export function openHotelTab(worktreeId: string, targetGroupId?: string): string | null {
  const store = useAppStore.getState()
  const existing = getHotelTabForWorktree(worktreeId)
  if (existing) {
    surfaceHotelTab(worktreeId, existing.id)
    return existing.id
  }
  const groupId =
    targetGroupId ??
    store.activeGroupIdByWorktree[worktreeId] ??
    store.groupsByWorktree[worktreeId]?.[0]?.id ??
    (ORCA_LAYOUT_OWNER_IS_MAIN ? store.ensureWorktreeRootGroup(worktreeId) : undefined)
  if (!groupId) {
    return null
  }
  const drawHere = (tabId?: string): string => {
    const id = tabId ?? createBrowserUuid()
    store.createUnifiedTab(worktreeId, 'hotel', {
      id,
      entityId: id,
      label: HOTEL_DEFAULT_TAB_LABEL,
      targetGroupId: groupId,
      activate: true
    })
    surfaceHotelTab(worktreeId, id)
    return id
  }
  // A paired server's frames draw this workspace; the Hotel is this desktop's own tab there.
  const serverEnvironmentId = ORCA_LAYOUT_OWNER_IS_MAIN
    ? runtimeEnvironmentIdUnlessTwin(store, worktreeId)
    : null
  if (serverEnvironmentId && isFrameDrawnServerWorkspace(serverEnvironmentId, worktreeId)) {
    const id = drawHere()
    noteDesktopCreatedServerTab(serverEnvironmentId, worktreeId, id)
    return id
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const tabId = createBrowserUuid()
    const sent = openContentTabThroughLayoutOwner(store, {
      worktreeId,
      entityId: tabId,
      command: { type: 'openHotelTab', tabId, groupId },
      facts: { label: HOTEL_DEFAULT_TAB_LABEL },
      shown: (shownId) => surfaceHotelTab(worktreeId, shownId),
      drawHere: () => drawHere(tabId)
    })
    if (sent) {
      return tabId
    }
  }
  return drawHere()
}
