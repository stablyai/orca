import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { useCallback } from 'react'
import { hasUnsentBrowserNotes } from '@/store/slices/browser/annotations/browser-page-annotation'
import { useAppStore } from '../../../store/index'
import { editorTabsNeedingSavePrompt } from '@/store/slices/editor/tabs/editor-tab-close-target'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { afterPendingTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  hasEditorFrameFlush,
  runAfterEditorFramesFlush
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { closeTerminalTab } from './terminal-tab-actions'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { closeWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-close'
import { getActiveWorktreeRuntimeEnvironmentId } from '../workbench/terminal-workspace-model'
import type { TerminalCloseController } from './use-terminal-close-actions'
import { useBulkTabCloseConfirmation } from './use-bulk-tab-close-confirmation'

export function useTerminalBulkCloseActions(
  controller: Pick<
    TerminalCloseController,
    'activeWorktreeId' | 'closeFile' | 'closeTab' | 'queueEditorCloseRequests'
  >
) {
  const { activeWorktreeId, closeTab, queueEditorCloseRequests } = controller
  const confirmBulkClose = useBulkTabCloseConfirmation()
  const closeTabBarTabsNow = useCallback(
    (tabIds: string[]) => {
      if (!activeWorktreeId) {
        return
      }
      const state = useAppStore.getState()
      const tabs = state.unifiedTabsByWorktree[activeWorktreeId] ?? []
      const byId = new Map(tabs.map((tab) => [tab.id, tab]))
      const byEntity = new Map(tabs.map((tab) => [tab.entityId, tab]))
      const selectedEditors = [
        ...new Set(
          tabIds.flatMap((id) => {
            const tab = byId.get(id) ?? byEntity.get(id)
            return tab && !tab.isPinned && isEditorTabContentType(tab.contentType) ? [tab] : []
          })
        )
      ]
      const promptIds = editorTabsNeedingSavePrompt(state, selectedEditors)
      const closingEditorIds = selectedEditors
        .filter((tab) => !promptIds.has(tab.id))
        .map((tab) => tab.id)
      for (const id of tabIds) {
        const unifiedTab = byId.get(id) ?? byEntity.get(id)
        // Bulk closes keep pinned tabs and tabs holding unsent browser notes open.
        if (
          unifiedTab?.isPinned ||
          (unifiedTab?.contentType === 'browser' &&
            hasUnsentBrowserNotes(state, unifiedTab.entityId))
        ) {
          continue
        }
        if (unifiedTab && isEditorTabContentType(unifiedTab.contentType)) {
          continue
        }
        if (unifiedTab?.contentType === 'browser') {
          closeWorkspaceBrowserTab(activeWorktreeId, unifiedTab.entityId, unifiedTab.id)
          continue
        }
        if (
          unifiedTab?.contentType === 'terminal' &&
          isWebRuntimeSessionActive(getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId))
        ) {
          closeTerminalTab(unifiedTab.entityId, { reason: 'user', skipRunningProcessConfirm: true })
          continue
        }
        if (unifiedTab?.contentType === 'agent-session') {
          state.closeUnifiedTab(unifiedTab.id, { recordClose: 'user' })
          continue
        }
        if ((state.tabsByWorktree[activeWorktreeId] ?? []).some((tab) => tab.id === id)) {
          closeTab(id)
        } else if (
          (state.browserTabsByWorktree[activeWorktreeId] ?? []).some((tab) => tab.id === id)
        ) {
          closeWorkspaceBrowserTab(activeWorktreeId, id)
          continue
        } else if (unifiedTab?.contentType === 'simulator') {
          state.closeUnifiedTab(unifiedTab.id)
        }
      }
      state.closeUnifiedTabs(closingEditorIds)
      if (promptIds.size > 0) {
        afterPendingTabs(closingEditorIds, () => queueEditorCloseRequests([...promptIds]))
      }
    },
    [activeWorktreeId, closeTab, queueEditorCloseRequests]
  )
  const closeTabBarTabs = useCallback(
    (tabIds: string[]) => {
      const state = useAppStore.getState()
      const tabs = activeWorktreeId ? (state.unifiedTabsByWorktree[activeWorktreeId] ?? []) : []
      const entityByTab = new Map(tabs.map((tab) => [tab.id, tab.entityId]))
      const fileIdOf = (id: string): string => entityByTab.get(id) ?? id
      // Why: a custom editor frame may still hold edits the dirty checks must see; only its tabs wait.
      const framed = tabIds.filter((id) => hasEditorFrameFlush(state, fileIdOf(id)))
      const framedIds = new Set(framed)
      closeTabBarTabsNow(tabIds.filter((id) => !framedIds.has(id)))
      if (framed.length > 0) {
        runAfterEditorFramesFlush(state, framed.map(fileIdOf), () => closeTabBarTabsNow(framed))
      }
    },
    [activeWorktreeId, closeTabBarTabsNow]
  )

  const selectScopeTabIds = useCallback(
    (
      scope: 'others' | 'right' | 'left',
      tabId: string,
      include: (tab: Tab | string) => boolean
    ): string[] => {
      if (!activeWorktreeId) {
        return []
      }
      const state = useAppStore.getState()
      const order = state.tabBarOrderByWorktree[activeWorktreeId] ?? []
      const index = order.indexOf(tabId)
      if (index === -1) {
        return []
      }
      let ids = order.filter((id) => id !== tabId)
      if (scope === 'right') {
        ids = order.slice(index + 1)
      } else if (scope === 'left') {
        ids = order.slice(0, index)
      }
      const tabs = state.unifiedTabsByWorktree[activeWorktreeId] ?? []
      const byId = new Map<string, Tab>()
      for (const tab of tabs) {
        byId.set(tab.id, tab)
        byId.set(tab.entityId, tab)
      }
      return ids.filter((id) => {
        const tab = byId.get(id)
        return !tab?.isPinned && include(tab ?? id)
      })
    },
    [activeWorktreeId]
  )
  const handleCloseOthers = useCallback(
    (tabId: string) => {
      confirmBulkClose(
        'others',
        (keep) => selectScopeTabIds('others', tabId, keep),
        closeTabBarTabs
      )
    },
    [closeTabBarTabs, confirmBulkClose, selectScopeTabIds]
  )
  const handleCloseTabsToRight = useCallback(
    (tabId: string) => {
      confirmBulkClose('right', (keep) => selectScopeTabIds('right', tabId, keep), closeTabBarTabs)
    },
    [closeTabBarTabs, confirmBulkClose, selectScopeTabIds]
  )
  const handleCloseTabsToLeft = useCallback(
    (tabId: string) => {
      confirmBulkClose('left', (keep) => selectScopeTabIds('left', tabId, keep), closeTabBarTabs)
    },
    [closeTabBarTabs, confirmBulkClose, selectScopeTabIds]
  )
  const handleCloseAllFiles = useCallback(() => {
    if (!activeWorktreeId) {
      return
    }
    confirmBulkClose(
      'editors',
      () =>
        (useAppStore.getState().unifiedTabsByWorktree[activeWorktreeId] ?? [])
          .filter((tab) => isEditorTabContentType(tab.contentType) && !tab.isPinned)
          .map((tab) => tab.id),
      closeTabBarTabs
    )
  }, [activeWorktreeId, closeTabBarTabs, confirmBulkClose])

  return {
    closeTabBarTabs,
    handleCloseOthers,
    handleCloseTabsToRight,
    handleCloseTabsToLeft,
    handleCloseAllFiles
  }
}

export type TerminalBulkCloseController = TerminalCloseController &
  ReturnType<typeof useTerminalBulkCloseActions>
