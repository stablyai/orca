import { toggleLightDarkTheme } from '@/lib/app-commands/toggle-light-dark-theme'
import { appStoreActions } from '@/store/actions'

const APP_SHORTCUT_ACTIONS = {
  toggleLightDarkTheme,
  toggleSidebar: appStoreActions.toggleSidebar,
  toggleRightSidebar: appStoreActions.toggleRightSidebar,
  setRightSidebarOpen: appStoreActions.setRightSidebarOpen,
  setRightSidebarTab: appStoreActions.setRightSidebarTab,
  showRightSidebarFiles: appStoreActions.showRightSidebarFiles,
  showRightSidebarSearch: appStoreActions.showRightSidebarSearch,
  openDiffNotesSendMenuForActiveWorktree: appStoreActions.openDiffNotesSendMenuForActiveWorktree
}

export function useAppShortcutActions() {
  return APP_SHORTCUT_ACTIONS
}
