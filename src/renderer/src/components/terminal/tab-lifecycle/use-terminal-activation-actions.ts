import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import { TOGGLE_TERMINAL_PANE_EXPAND_EVENT } from '@/constants/terminal'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { getActiveWorktreeRuntimeEnvironmentId } from '../workbench/terminal-workspace-model'
import type { TerminalBulkCloseController } from './use-terminal-bulk-close-actions'

export function useTerminalActivationActions(controller: TerminalBulkCloseController) {
  const { activeWorktreeId, setActiveBrowserTab, setActiveTab, setActiveTabType } = controller
  const handleActivateTab = useCallback(
    (tabId: string) => {
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      if (activeWorktreeId && isWebRuntimeSessionActive(runtimeEnvironmentId)) {
        void activateWebRuntimeSessionTab({
          worktreeId: activeWorktreeId,
          tabId,
          environmentId: runtimeEnvironmentId,
          leafId: useAppStore.getState().terminalLayoutsByTabId[tabId]?.activeLeafId ?? null
        })
      }
      setActiveTab(tabId)
      setActiveTabType('terminal', activeWorktreeId)
    },
    [activeWorktreeId, setActiveTab, setActiveTabType]
  )

  const handleTogglePaneExpand = useCallback(
    (tabId: string) => {
      setActiveTab(tabId)
      requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent(TOGGLE_TERMINAL_PANE_EXPAND_EVENT, { detail: { tabId } })
        )
      })
    },
    [setActiveTab]
  )

  const handleActivateBrowserTab = useCallback(
    (tabId: string) => {
      const state = useAppStore.getState()
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      if (
        activeWorktreeId &&
        isWebRuntimeSessionActive(runtimeEnvironmentId) &&
        browserWorkspaceHasRemoteOwner(state, tabId, runtimeEnvironmentId)
      ) {
        void activateWebRuntimeSessionTab({
          worktreeId: activeWorktreeId,
          tabId,
          environmentId: runtimeEnvironmentId
        })
      }
      setActiveBrowserTab(tabId)
      setActiveTabType('browser', activeWorktreeId)
    },
    [activeWorktreeId, setActiveBrowserTab, setActiveTabType]
  )

  return { handleActivateTab, handleTogglePaneExpand, handleActivateBrowserTab }
}

export type TerminalActivationController = TerminalBulkCloseController &
  ReturnType<typeof useTerminalActivationActions>
