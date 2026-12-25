import { useCallback, useEffect } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { PaneCwdMap } from './resolve-split-cwd'
import {
  REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT,
  type RequestActiveTerminalPaneSplitDetail
} from '@/constants/terminal'
import { splitTerminalPaneWithInheritedCwd } from './terminal-pane-split-with-inherited-cwd'
import { useAppStore } from '@/store/index'

type UseTerminalPaneSplitActionsDeps = {
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  paneCwdRef: React.RefObject<PaneCwdMap>
  contextPaneIdRef: React.RefObject<number | null>
  tabId: string
  worktreeId: string
  fallbackCwd: string
  resolveMenuPane: () => ManagedPane | null
  expandedPaneIdRef: React.RefObject<number | null>
  toggleExpandPane: (paneId: number) => void
}

type TerminalPaneSplitActions = {
  onSplitRight: () => void
  onSplitDown: () => void
}

export function useTerminalPaneSplitActions({
  managerRef,
  paneTransportsRef,
  paneCwdRef,
  contextPaneIdRef,
  tabId,
  worktreeId,
  fallbackCwd,
  resolveMenuPane,
  expandedPaneIdRef,
  toggleExpandPane
}: UseTerminalPaneSplitActionsDeps): TerminalPaneSplitActions {
  const splitWithInheritedCwd = useCallback(
    (
      direction: 'vertical' | 'horizontal',
      source: 'contextual_tour' | 'context_menu' = 'context_menu'
    ): void => {
      const pane = resolveMenuPane()
      const manager = managerRef.current
      if (!pane || !manager) {
        return
      }
      // Splitting exits the expanded view so the new pane is visible, like the keyboard split.
      const expandedPaneId = expandedPaneIdRef.current
      if (expandedPaneId !== null) {
        toggleExpandPane(expandedPaneId)
      }
      splitTerminalPaneWithInheritedCwd({
        worktreeId,
        tabId,
        manager,
        getManager: () => managerRef.current,
        paneTransports: paneTransportsRef.current,
        paneCwdMap: paneCwdRef.current,
        fallbackCwd,
        pane,
        direction,
        source
      })
    },
    [
      expandedPaneIdRef,
      fallbackCwd,
      managerRef,
      paneCwdRef,
      paneTransportsRef,
      resolveMenuPane,
      tabId,
      toggleExpandPane,
      worktreeId
    ]
  )

  const onSplitRight = (): void => splitWithInheritedCwd('vertical')
  const onSplitDown = (): void => splitWithInheritedCwd('horizontal')

  useEffect(() => {
    const onRequestSplit = (event: Event): void => {
      const detail = (event as CustomEvent<RequestActiveTerminalPaneSplitDetail>).detail
      if (detail?.tabId && detail.tabId !== tabId) {
        return
      }
      contextPaneIdRef.current = null
      splitWithInheritedCwd(detail?.direction ?? 'vertical', getRequestedSplitTelemetrySource())
    }
    window.addEventListener(REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT, onRequestSplit)
    return () =>
      window.removeEventListener(REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT, onRequestSplit)
    // Re-register the tour action so splitWithInheritedCwd uses the current pane and fallback cwd.
  }, [tabId, splitWithInheritedCwd, contextPaneIdRef])

  return { onSplitRight, onSplitDown }
}

function getRequestedSplitTelemetrySource(): 'contextual_tour' | 'context_menu' {
  return useAppStore.getState().activeContextualTourId === 'workspace-agent-sessions'
    ? 'contextual_tour'
    : 'context_menu'
}
