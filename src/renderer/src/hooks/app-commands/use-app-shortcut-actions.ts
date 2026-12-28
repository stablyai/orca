import { cancelPendingBotItemOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { appStoreActions } from '@/store/actions'

// Only a shortcut that actually runs supersedes an item link, including Find in Folder.
function sidebarShortcut<Args extends unknown[]>(run: (...args: Args) => void) {
  return (...args: Args) => {
    cancelPendingBotItemOpen()
    run(...args)
  }
}

const APP_SHORTCUT_ACTIONS = {
  toggleSidebar: appStoreActions.toggleSidebar,
  toggleRightSidebar: sidebarShortcut(appStoreActions.toggleRightSidebar),
  setRightSidebarOpen: appStoreActions.setRightSidebarOpen,
  setRightSidebarTab: sidebarShortcut(appStoreActions.setRightSidebarTab),
  showRightSidebarFiles: sidebarShortcut(appStoreActions.showRightSidebarFiles),
  showRightSidebarSearch: sidebarShortcut(appStoreActions.showRightSidebarSearch),
  openDiffNotesSendMenuForActiveWorktree: appStoreActions.openDiffNotesSendMenuForActiveWorktree
}

export function useAppShortcutActions() {
  return APP_SHORTCUT_ACTIONS
}
