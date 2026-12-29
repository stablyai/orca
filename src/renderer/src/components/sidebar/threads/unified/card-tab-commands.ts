import { activateBrowserTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import {
  isUnifiedTabOwnedByWorktree,
  findAmbiguousWorktreeIds,
  getPaletteOwnershipWorktreeIds
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import { activateBrowserPagePaletteResult } from '@/lib/browser/palette/browser-page-palette-activation'
import { activateSimulatorTabPaletteResult } from '@/lib/simulator/tabs/simulator-tab-palette-activation'
import { activateWorkspaceTabPaletteResult } from '@/lib/workspace/search/tabs/workspace-tab-palette-activation'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

// A preview or the folder's host can change while the command module loads.
function getCurrentCardTab(
  tab: Tab,
  executionHostId: ExecutionHostId | undefined
): Tab | undefined {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(tab.worktreeId, executionHostId)
  const matches = state.unifiedTabsByWorktree[tab.worktreeId]?.filter((row) => row.id === tab.id)
  if (
    !!worktree &&
    matches?.length === 1 &&
    matches[0].entityId === tab.entityId &&
    matches[0].executionHostId === tab.executionHostId &&
    matches[0].contentType === tab.contentType &&
    isUnifiedTabOwnedByWorktree(
      matches[0],
      worktree,
      findAmbiguousWorktreeIds(getPaletteOwnershipWorktreeIds(state))
    )
  ) {
    return matches[0]
  }
  return undefined
}

/** False when the tab is gone. */
export function openCardTab(captured: Tab, executionHostId: ExecutionHostId | undefined): boolean {
  const tab = getCurrentCardTab(captured, executionHostId)
  if (!tab) {
    return false
  }
  const { id: tabId, entityId, groupId, worktreeId, contentType } = tab
  if (contentType === 'browser') {
    const state = useAppStore.getState()
    const browser = state.browserTabsByWorktree[worktreeId]?.find(({ id }) => id === entityId)
    const pageId = browser?.activePageId ?? state.browserPagesByWorkspace[entityId]?.[0]?.id
    if (!pageId) {
      return false
    }
    const activation = activateBrowserPagePaletteResult({
      executionHostId,
      pageId,
      workspaceId: entityId,
      worktreeId
    })
    if (activation.status === 'activated') {
      activateBrowserTabOnOwner(worktreeId, tabId, entityId)
      requestBrowserFocus({ pageId: activation.pageId, target: activation.focusTarget })
    }
    return activation.status !== 'failed'
  }
  if (contentType === 'simulator') {
    return (
      activateSimulatorTabPaletteResult({ executionHostId, tabId, worktreeId }).status !== 'failed'
    )
  }
  if (contentType === 'room') {
    return false
  }
  return (
    activateWorkspaceTabPaletteResult({
      executionHostId,
      contentType,
      entityId,
      groupId,
      tabId,
      worktreeId
    }).status !== 'failed'
  )
}

export function closeCardTab(tab: Tab, executionHostId: ExecutionHostId | undefined): void {
  if (getCurrentCardTab(tab, executionHostId)) {
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: tab.worktreeId, tabId: tab.id }
    })
  }
}
