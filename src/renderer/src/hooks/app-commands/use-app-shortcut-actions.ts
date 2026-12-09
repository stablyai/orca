import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../store/index'
import {
  focusActiveCellForRightSidebar,
  toggleRightSidebarFromGrid
} from '@/lib/workspace/grid-view/grid-view-activation'

export function useAppShortcutActions() {
  // One shallow action subscription avoids an equality check per action on every store mutation.
  const actions = useAppStore(
    useShallow((s) => ({
      toggleSidebar: s.toggleSidebar,
      toggleRightSidebar: s.toggleRightSidebar,
      setRightSidebarOpen: s.setRightSidebarOpen,
      setRightSidebarTab: s.setRightSidebarTab,
      showRightSidebarFiles: s.showRightSidebarFiles,
      showRightSidebarSearch: s.showRightSidebarSearch,
      openDiffNotesSendMenuForActiveWorktree: s.openDiffNotesSendMenuForActiveWorktree
    }))
  )
  // The grid hides the right sidebar, so its shortcuts open the active cell alone, where it shows.
  return useMemo(
    () => ({
      ...actions,
      toggleRightSidebar: () => toggleRightSidebarFromGrid(actions),
      setRightSidebarTab: (...args: Parameters<typeof actions.setRightSidebarTab>) => {
        focusActiveCellForRightSidebar()
        actions.setRightSidebarTab(...args)
      },
      showRightSidebarFiles: () => {
        focusActiveCellForRightSidebar()
        actions.showRightSidebarFiles()
      },
      showRightSidebarSearch: (...args: Parameters<typeof actions.showRightSidebarSearch>) => {
        focusActiveCellForRightSidebar()
        actions.showRightSidebarSearch(...args)
      }
    }),
    [actions]
  )
}
