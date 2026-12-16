import { appStoreActions } from '@/store/actions'
import {
  focusActiveCellForRightSidebar,
  toggleRightSidebarFromGrid
} from '@/lib/workspace/grid-view/grid-view-activation'

const STORE_SHORTCUT_ACTIONS = {
  toggleSidebar: appStoreActions.toggleSidebar,
  toggleRightSidebar: appStoreActions.toggleRightSidebar,
  setRightSidebarOpen: appStoreActions.setRightSidebarOpen,
  setRightSidebarTab: appStoreActions.setRightSidebarTab,
  showRightSidebarFiles: appStoreActions.showRightSidebarFiles,
  showRightSidebarSearch: appStoreActions.showRightSidebarSearch,
  openDiffNotesSendMenuForActiveWorktree: appStoreActions.openDiffNotesSendMenuForActiveWorktree
}

// The grid hides the right sidebar, so its shortcuts open the active cell alone, where it shows.
const APP_SHORTCUT_ACTIONS = {
  ...STORE_SHORTCUT_ACTIONS,
  toggleRightSidebar: () => toggleRightSidebarFromGrid(STORE_SHORTCUT_ACTIONS),
  setRightSidebarTab: (...args: Parameters<typeof STORE_SHORTCUT_ACTIONS.setRightSidebarTab>) => {
    focusActiveCellForRightSidebar()
    STORE_SHORTCUT_ACTIONS.setRightSidebarTab(...args)
  },
  showRightSidebarFiles: () => {
    focusActiveCellForRightSidebar()
    STORE_SHORTCUT_ACTIONS.showRightSidebarFiles()
  },
  showRightSidebarSearch: (
    ...args: Parameters<typeof STORE_SHORTCUT_ACTIONS.showRightSidebarSearch>
  ) => {
    focusActiveCellForRightSidebar()
    STORE_SHORTCUT_ACTIONS.showRightSidebarSearch(...args)
  }
}

export function useAppShortcutActions() {
  return APP_SHORTCUT_ACTIONS
}
