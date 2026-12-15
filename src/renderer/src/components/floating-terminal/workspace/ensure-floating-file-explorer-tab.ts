import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import {
  afterPendingTab,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'

/** The explorer tab main is still opening: one per floating workspace. */
let openingTabId: string | null = null

function surfaceExplorerTab(tabId: string): void {
  const store = useAppStore.getState()
  store.activateTab(tabId)
  const groupId = store.getTab(tabId)?.groupId
  if (groupId) {
    store.focusGroup(FLOATING_TERMINAL_WORKTREE_ID, groupId)
  }
  store.setActiveTabType('file-explorer', FLOATING_TERMINAL_WORKTREE_ID)
}

/** One explorer tab per floating workspace: re-adding it surfaces the existing tab instead of stacking duplicates. */
export function ensureFloatingFileExplorerTab(targetGroupId?: string): string {
  const store = useAppStore.getState()
  const existing = (store.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []).find(
    (tab) => tab.contentType === 'file-explorer'
  )
  if (existing) {
    surfaceExplorerTab(existing.id)
    return existing.id
  }
  if (openingTabId && isPendingTab(openingTabId)) {
    return openingTabId
  }
  const groupId =
    targetGroupId ??
    store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ??
    store.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.[0]?.id ??
    store.ensureWorktreeRootGroup(FLOATING_TERMINAL_WORKTREE_ID)
  const label = translate('fileExplorer.tabTitle', 'File Explorer')
  const tabId = createBrowserUuid()
  const drawHere = (): string => {
    const tab = store.createUnifiedTab(FLOATING_TERMINAL_WORKTREE_ID, 'file-explorer', {
      id: tabId,
      entityId: tabId,
      label,
      targetGroupId: groupId,
      activate: true
    })
    surfaceExplorerTab(tab.id)
    return tab.id
  }
  // Main owns the tab so it persists across restart and closes through the layout owner.
  const sent = openContentTabThroughLayoutOwner(store, {
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    entityId: tabId,
    command: { type: 'openFileExplorerTab', tabId, groupId },
    facts: { label },
    shown: surfaceExplorerTab,
    drawHere
  })
  if (!sent) {
    return drawHere()
  }
  openingTabId = tabId
  afterPendingTab(tabId, () => {
    if (openingTabId === tabId) {
      openingTabId = null
    }
  })
  return tabId
}
