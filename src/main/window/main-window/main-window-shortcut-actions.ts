import type { BrowserWindow } from 'electron'
import type { WindowShortcutAction } from '../../../shared/keybindings/window-shortcut-policy'
import { reloadWithRendererCheckpoint } from '../renderer-relays/native-unload-coordinator'

// Load the guarded command only on Quit so shortcut routers do not initialize startup services.
export function quitFromShortcut(): void {
  void import('../../startup/main-window/main-window-actions').then(({ quitFromUserCommand }) =>
    quitFromUserCommand()
  )
}

export function sendResolvedWindowShortcutAction(
  mainWindow: BrowserWindow,
  action: WindowShortcutAction,
  onBeforeReload?: (options: { ignoreCache: boolean; webContentsId: number }) => void,
  options?: { preferBrowserAddressBar?: boolean }
): void {
  switch (action.type) {
    // The renderer's DictationController re-checks enabled and ignores hold mode, so this path needs no voice guards.
    case 'dictationKeyDown':
      mainWindow.webContents.send('ui:dictationKeyDown')
      return
    case 'zoom':
      mainWindow.webContents.send('terminal:zoom', action.direction)
      return
    case 'quit':
      return quitFromShortcut()
    case 'openSettings':
      mainWindow.webContents.send('ui:openSettings')
      return
    case 'forceReload':
      void reloadWithRendererCheckpoint(mainWindow.webContents, true, onBeforeReload).catch(
        () => {}
      )
      return
    case 'toggleLeftSidebar':
      mainWindow.webContents.send('ui:toggleLeftSidebar')
      return
    case 'toggleRightSidebar':
      if (options?.preferBrowserAddressBar) {
        mainWindow.webContents.send('ui:toggleRightSidebar', { preferBrowserAddressBar: true })
      } else {
        mainWindow.webContents.send('ui:toggleRightSidebar')
      }
      return
    case 'toggleWorktreePalette':
      mainWindow.webContents.send('ui:toggleWorktreePalette')
      return
    case 'toggleFloatingTerminal':
      mainWindow.webContents.send('ui:toggleFloatingTerminal')
      return
    case 'toggleQuickOpen':
      mainWindow.webContents.send('ui:toggleQuickOpen')
      return
    case 'toggleQuickCommandsMenu':
      mainWindow.webContents.send('ui:toggleQuickCommandsMenu')
      return
    case 'openNewWorkspace':
      mainWindow.webContents.send('ui:openNewWorkspace')
      return
    case 'openWorkspaceBoard':
      mainWindow.webContents.send('ui:openWorkspaceBoard')
      return
    case 'openTasks':
      mainWindow.webContents.send('ui:openTasks')
      return
    case 'toggleAgentDashboard':
      mainWindow.webContents.send('ui:toggleAgentDashboard')
      return
    case 'switchRecentTab':
      mainWindow.webContents.send('ui:switchRecentTab')
      return
    case 'jumpToWorktreeIndex':
      mainWindow.webContents.send('ui:jumpToWorktreeIndex', action.index)
      return
    case 'jumpToTabIndex':
      mainWindow.webContents.send('ui:jumpToTabIndex', action.index)
      return
    case 'worktreeHistoryNavigate':
      mainWindow.webContents.send('ui:worktreeHistoryNavigate', action.direction)
  }
}
