import { useEffect } from 'react'
import { WORKSPACE_LIST_REGION_ID } from '@/components/app-rail/app-rail-layout'
import { focusFrontPane } from './front-pane-focus'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

const LEFT_PANEL = `#${WORKSPACE_LIST_REGION_ID}`
const RIGHT_PANEL = '[data-right-sidebar-open]'

/** Hiding a side panel removes the control that had focus; the front pane takes the keyboard. */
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
      // The panel is still on screen here; React removes it before the next frame.
      if (document.activeElement?.closest(hiddenPanels.join(','))) {
        requestAnimationFrame(() => {
          const isFocusLost = document.activeElement === document.body
          if (isFocusLost && selectWorkspaceShown(useAppStore.getState(), activeWorktreeId)) {
            focusFrontPane(activeWorktreeId)
          }
        })
      }
    })
  }, [])
}
