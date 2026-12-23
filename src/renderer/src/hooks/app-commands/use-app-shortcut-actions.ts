import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'

const APP_SHORTCUT_ACTIONS = {
  toggleSidebar: appStoreActions.toggleSidebar,
  toggleRightSidebar: (fromPlugin = false) => {
    // commands.run still toggles, but only a person's shortcut changes their per-bot choice.
    if (fromPlugin) {
      const state = useAppStore.getState()
      state.setRightSidebarOpenFromPlugin(!state.rightSidebarOpen)
    } else {
      appStoreActions.toggleRightSidebar()
    }
  },
  setRightSidebarOpen: appStoreActions.setRightSidebarOpen,
  setRightSidebarTab: appStoreActions.setRightSidebarTab,
  showRightSidebarFiles: appStoreActions.showRightSidebarFiles,
  showRightSidebarSearch: appStoreActions.showRightSidebarSearch,
  openDiffNotesSendMenuForActiveWorktree: appStoreActions.openDiffNotesSendMenuForActiveWorktree
}

export function useAppShortcutActions() {
  return APP_SHORTCUT_ACTIONS
}
