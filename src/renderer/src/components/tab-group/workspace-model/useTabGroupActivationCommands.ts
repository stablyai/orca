import { useCallback } from 'react'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '../../../store/index'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { TOGGLE_TERMINAL_PANE_EXPAND_EVENT } from '@/constants/terminal'
import { activateWebRuntimeSessionTab } from '../../../runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '../../../runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { recordDesktopLocalTabPick } from '@/lib/bots/phone-continuation'
import type { TabGroupWorktreeSnapshot } from './useTabGroupItemProjections'
import { appStoreActions } from '@/store/actions'

export function useTabGroupActivationCommands({
  groupId,
  worktreeId,
  groupTabs,
  worktreeState
}: {
  groupId: string
  worktreeId: string
  groupTabs: Tab[]
  worktreeState: TabGroupWorktreeSnapshot
}) {
  const focusGroup = appStoreActions.focusGroup
  const activateTab = appStoreActions.activateTab
  const setActiveTab = appStoreActions.setActiveTab
  const setActiveTabType = appStoreActions.setActiveTabType
  const setActiveFile = appStoreActions.setActiveFile
  const setActiveBrowserTab = appStoreActions.setActiveBrowserTab

  const activateTerminal = useCallback(
    (terminalId: string, leafId?: string) => {
      const item = groupTabs.find(
        (candidate) => candidate.entityId === terminalId && candidate.contentType === 'terminal'
      )
      if (!item) {
        return
      }
      recordDesktopLocalTabPick(worktreeId)
      focusGroup(worktreeId, groupId)
      activateTab(item.id)
      const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
        useAppStore.getState(),
        worktreeId
      )
      const activeLeafId =
        leafId ?? worktreeState.terminalLayoutsByTabId[terminalId]?.activeLeafId ?? null
      if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
        void activateWebRuntimeSessionTab({
          worktreeId,
          tabId: terminalId,
          environmentId: runtimeEnvironmentId,
          expectedCurrentLocalTabId: item.id,
          leafId: activeLeafId
        })
      }
      setActiveTab(terminalId)
      setActiveTabType('terminal', worktreeId)
      // A pane pick schedules its own focus. A delayed tab restore would override it.
      if (!leafId) {
        focusTerminalTabSurface(terminalId, activeLeafId)
      }
    },
    [
      activateTab,
      focusGroup,
      groupId,
      groupTabs,
      setActiveTab,
      setActiveTabType,
      worktreeState.terminalLayoutsByTabId,
      worktreeId
    ]
  )

  const toggleTerminalPaneExpand = useCallback(
    (terminalId: string) => {
      const item = groupTabs.find(
        (candidate) => candidate.entityId === terminalId && candidate.contentType === 'terminal'
      )
      if (!item) {
        return
      }
      // Why: the collapse icon stops pointer propagation, so activate here since the normal tab handler won't have run.
      activateTerminal(terminalId)
      requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent(TOGGLE_TERMINAL_PANE_EXPAND_EVENT, {
            detail: { tabId: terminalId }
          })
        )
      })
    },
    [activateTerminal, groupTabs]
  )

  const activateEditor = useCallback(
    (tabId: string) => {
      const item = groupTabs.find((candidate) => candidate.id === tabId)
      if (!item) {
        return
      }
      recordDesktopLocalTabPick(worktreeId)
      focusGroup(worktreeId, groupId)
      activateTab(item.id)
      if (item.contentType === 'simulator') {
        setActiveTabType('simulator', worktreeId)
        // simulator has no editor file entity
      } else {
        setActiveFile(item.entityId, worktreeId)
        setActiveTabType('editor', worktreeId)
      }
    },
    [activateTab, focusGroup, groupId, groupTabs, setActiveFile, setActiveTabType, worktreeId]
  )

  const activateBrowser = useCallback(
    (browserTabId: string) => {
      const item = groupTabs.find(
        (candidate) => candidate.entityId === browserTabId && candidate.contentType === 'browser'
      )
      if (!item) {
        return
      }
      recordDesktopLocalTabPick(worktreeId)
      focusGroup(worktreeId, groupId)
      activateTab(item.id)
      const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
        useAppStore.getState(),
        worktreeId
      )
      if (
        isWebRuntimeSessionActive(runtimeEnvironmentId) &&
        browserWorkspaceHasRemoteOwner(useAppStore.getState(), browserTabId, runtimeEnvironmentId)
      ) {
        void activateWebRuntimeSessionTab({
          worktreeId,
          tabId: item.id,
          environmentId: runtimeEnvironmentId,
          expectedCurrentLocalTabId: item.id
        })
      }
      setActiveBrowserTab(browserTabId, worktreeId)
      setActiveTabType('browser', worktreeId)
    },
    [activateTab, focusGroup, groupId, groupTabs, setActiveBrowserTab, setActiveTabType, worktreeId]
  )

  const activateAgentSession = useCallback(
    (tabId: string) => {
      const room = groupTabs.find((item) => item.id === tabId && item.contentType === 'room')
      if (!room) {
        activateStructuredAgentSessionTab({ worktreeId, tabId })
        return
      }
      // A room has no host session to select; it is in front once its tab is.
      recordDesktopLocalTabPick(worktreeId)
      focusGroup(worktreeId, groupId)
      activateTab(room.id)
      setActiveTabType('agent-session', worktreeId)
    },
    [activateTab, focusGroup, groupId, groupTabs, setActiveTabType, worktreeId]
  )

  return {
    activateTerminal,
    toggleTerminalPaneExpand,
    activateEditor,
    activateBrowser,
    activateAgentSession
  }
}
