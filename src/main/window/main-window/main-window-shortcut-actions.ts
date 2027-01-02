import type { BrowserWindow } from 'electron'
import type { WindowShortcutAction } from '../../../shared/keybindings/window-shortcut-policy'
import { reloadWithRendererCheckpoint } from '../renderer-relays/native-unload-coordinator'

export function sendResolvedWindowShortcutAction(
  mainWindow: BrowserWindow,
  action: WindowShortcutAction,
  onBeforeReload?: (options: { ignoreCache: boolean; webContentsId: number }) => void,
  options?: { preferBrowserAddressBar?: boolean; dictationHold?: boolean }
): void {
  switch (action.type) {
    // The renderer's dictation hooks re-check enabled and mode, so this path needs no voice guards.
    case 'dictationKeyDown':
      if (options?.dictationHold && action.doubleTapModifier) {
        mainWindow.webContents.send('ui:dictationHoldStart', {
          modifier: action.doubleTapModifier
        })
      } else {
        mainWindow.webContents.send('ui:dictationKeyDown')
      }
      return
    case 'zoom':
      mainWindow.webContents.send('terminal:zoom', action.direction)
      return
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
      mainWindow.webContents.send('ui:openNewWorkspace', action.startInChat)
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
