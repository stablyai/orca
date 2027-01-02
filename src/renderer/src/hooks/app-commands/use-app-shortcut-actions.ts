import { appStoreActions } from '@/store/actions'

const APP_SHORTCUT_ACTIONS = {
  toggleSidebar: appStoreActions.toggleSidebar,
  toggleRightSidebar: appStoreActions.toggleRightSidebar,
  setRightSidebarOpen: appStoreActions.setRightSidebarOpen,
  setRightSidebarTab: appStoreActions.setRightSidebarTab,
  showRightSidebarFiles: appStoreActions.showRightSidebarFiles,
  showRightSidebarSearch: appStoreActions.showRightSidebarSearch,
  showAiVaultSearch: appStoreActions.showAiVaultSearch,
  openDiffNotesSendMenuForActiveWorktree: appStoreActions.openDiffNotesSendMenuForActiveWorktree
}

export function useAppShortcutActions() {
  return APP_SHORTCUT_ACTIONS
}
