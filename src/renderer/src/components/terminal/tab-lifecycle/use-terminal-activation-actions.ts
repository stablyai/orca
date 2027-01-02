import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import { TOGGLE_TERMINAL_PANE_EXPAND_EVENT } from '@/constants/terminal'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { getActiveWorktreeRuntimeEnvironmentId } from '../workbench/terminal-workspace-model'
import type { TerminalBulkCloseController } from './use-terminal-bulk-close-actions'

export function useTerminalActivationActions(controller: TerminalBulkCloseController) {
  const { activeWorktreeId, setActiveBrowserTab, setActiveTab, setActiveTabType } = controller
  const handleActivateTab = useCallback(
    (tabId: string, leafId?: string) => {
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      setActiveTab(tabId)
      setActiveTabType('terminal', activeWorktreeId)
      if (activeWorktreeId && isWebRuntimeSessionActive(runtimeEnvironmentId)) {
        const state = useAppStore.getState()
        void activateWebRuntimeSessionTab({
          worktreeId: activeWorktreeId,
          tabId,
          environmentId: runtimeEnvironmentId,
          expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(state, activeWorktreeId),
          leafId: leafId ?? state.terminalLayoutsByTabId[tabId]?.activeLeafId ?? null
        })
      }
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
      const activatesRemoteOwner =
        Boolean(activeWorktreeId) &&
        isWebRuntimeSessionActive(runtimeEnvironmentId) &&
        browserWorkspaceHasRemoteOwner(state, tabId, runtimeEnvironmentId)
      setActiveBrowserTab(tabId)
      setActiveTabType('browser', activeWorktreeId)
      if (activatesRemoteOwner && activeWorktreeId) {
        void activateWebRuntimeSessionTab({
          worktreeId: activeWorktreeId,
          tabId,
          environmentId: runtimeEnvironmentId,
          expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(
            useAppStore.getState(),
            activeWorktreeId
          )
        })
      }
    },
    [activeWorktreeId, setActiveBrowserTab, setActiveTabType]
  )

  return { handleActivateTab, handleTogglePaneExpand, handleActivateBrowserTab }
}

export type TerminalActivationController = TerminalBulkCloseController &
  ReturnType<typeof useTerminalActivationActions>
