import { appStoreActions } from '@/store/actions'
import { trackPullRequestShortcutOpened } from '@/components/right-sidebar/checks-panel/pull-request-sidebar-telemetry'

const APP_SHORTCUT_ACTIONS = {
  toggleSidebar: appStoreActions.toggleSidebar,
  toggleRightSidebar: appStoreActions.toggleRightSidebar,
  setRightSidebarOpen: appStoreActions.setRightSidebarOpen,
  setRightSidebarTab: (...args: Parameters<typeof appStoreActions.setRightSidebarTab>) => {
    if (args[0] === 'checks') {
      trackPullRequestShortcutOpened()
    }
    appStoreActions.setRightSidebarTab(...args)
  },
  showRightSidebarFiles: appStoreActions.showRightSidebarFiles,
  showRightSidebarSearch: appStoreActions.showRightSidebarSearch,
  openDiffNotesSendMenuForActiveWorktree: appStoreActions.openDiffNotesSendMenuForActiveWorktree
}

export function useAppShortcutActions() {
  return APP_SHORTCUT_ACTIONS
}
