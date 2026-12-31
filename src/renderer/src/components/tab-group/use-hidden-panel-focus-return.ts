import { useEffect } from 'react'
import { WORKSPACE_LIST_REGION_ID } from '@/components/app-rail/app-rail-layout'
import { focusFrontPane } from './front-pane-focus'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

const LEFT_PANEL = `:is(#${WORKSPACE_LIST_REGION_ID}, [data-sidebar-resize-handle])`
const RIGHT_PANEL = '[data-right-sidebar-open]'

/** Hiding a side panel removes or clips the control that had focus; the front pane takes the keyboard. */
export function useHiddenPanelFocusReturn(): void {
  useEffect(() => {
    let previous = useAppStore.getState()
    return subscribeAppStoreKeys(['sidebarOpen', 'rightSidebarOpen'], () => {
      const state = useAppStore.getState()
      const hiddenPanels = [
        ...(previous.sidebarOpen && !state.sidebarOpen ? [LEFT_PANEL] : []),
        ...(previous.rightSidebarOpen && !state.rightSidebarOpen ? [RIGHT_PANEL] : [])
      ]
      previous = state
      const { activeWorktreeId } = state
      if (hiddenPanels.length === 0 || !activeWorktreeId) {
        return
      }
      // The panel is still on screen here; React hides it before the next frame.
      const panel = document.activeElement?.closest(hiddenPanels.join(','))
      if (!panel) {
        return
      }
      const openKey = panel.matches(RIGHT_PANEL) ? 'rightSidebarOpen' : 'sidebarOpen'
      requestAnimationFrame(() => {
        const current = useAppStore.getState()
        if (current[openKey] || !selectWorkspaceShown(current, activeWorktreeId)) {
          return
        }
        const focused = document.activeElement
        // Some controls stay mounted at zero width and would keep the keyboard.
        if (focused instanceof HTMLElement && panel.contains(focused)) {
          focused.blur()
        }
        // This leaves a control that has taken the keyboard since then alone.
        focusFrontPane(activeWorktreeId)
      })
    })
  }, [])
}
