import { useCallback } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { focusPaneIfFocusUnclaimed } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { isPaneTabMovePending } from '../layout/detach/pending-pane-tab-move'
import { splitTerminalPaneWithInheritedCwd } from '../layout/split/terminal-pane-split-with-inherited-cwd'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

/** Runs once the press that is going on has ended, as a click or a drag, and what it opened is there. */
function afterPress(run: () => void): void {
  const onEnd = (): void => {
    window.removeEventListener('pointerup', onEnd, true)
    window.removeEventListener('pointercancel', onEnd, true)
    requestAnimationFrame(() => requestAnimationFrame(run))
  }
  window.addEventListener('pointerup', onEnd, true)
  window.addEventListener('pointercancel', onEnd, true)
}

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
      const pressedLeafId = managerRef.current?.getLeafId(paneId)
      managerRef.current?.setActivePane(paneId, { focus: false, interaction: 'user' })
      // The press took the keyboard from the terminal. A rename or a menu that it opened keeps it.
      afterPress(() => {
        const pane = managerRef.current?.getActivePane()
        // Focusing the source would pull the active group back from the tab the pane is moving to.
        if (pane && pane.leafId === pressedLeafId && !isPaneTabMovePending(pane.leafId)) {
          focusPaneIfFocusUnclaimed(pane)
        }
      })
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
