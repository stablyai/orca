import { useCallback } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { splitTerminalPaneWithInheritedCwd } from '../layout/split/terminal-pane-split-with-inherited-cwd'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useTerminalPaneHeaderActions({
  tabSurface,
  paneHost,
  expansion,
  expandActions
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'expansion' | 'expandActions'>) {
  const { cwd, worktreeId, tabId } = tabSurface
  const { managerRef, paneTransportsRef, paneCwdRef } = paneHost
  const { expandedPaneIdRef } = expansion
  const { toggleExpandPane } = expandActions
  const activatePaneTitleInteraction = useCallback(
    (paneId: number): void => {
      managerRef.current?.setActivePane(paneId, { focus: false, interaction: 'user' })
    },
    [managerRef]
  )
  const splitTerminalPaneFromHeader = useCallback(
    (pane: ManagedPane, direction: 'vertical' | 'horizontal') => {
      const manager = managerRef.current
      if (!manager) {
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
        fallbackCwd: cwd ?? '',
        pane,
        direction,
        source: 'context_menu'
      })
    },
    [
      cwd,
      expandedPaneIdRef,
      managerRef,
      paneCwdRef,
      paneTransportsRef,
      tabId,
      toggleExpandPane,
      worktreeId
    ]
  )
  const beginPaneDragFromHeader = useCallback(
    (paneId: number, handle: HTMLElement, event: PointerEvent) => {
      managerRef.current?.beginPaneDragFromPointerDown(paneId, handle, event)
    },
    [managerRef]
  )
  return { activatePaneTitleInteraction, splitTerminalPaneFromHeader, beginPaneDragFromHeader }
}
