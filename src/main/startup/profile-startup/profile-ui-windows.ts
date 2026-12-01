import type { BrowserWindow } from 'electron'
import { mainProcessState as state } from '../main-process-state'
import { getDashboardPopoutWindow } from '../../window/dashboard-popout-window'
import { getWorkspaceSpaceWindow } from '../../window/workspace-space-window'

/** Browser guests, extension windows and utility renderers are not profile UI documents. */
export function getProfileUIWindows(): BrowserWindow[] {
  return [state.mainWindow, getDashboardPopoutWindow(), getWorkspaceSpaceWindow()].filter(
    (window): window is BrowserWindow =>
      window !== null && !window.isDestroyed() && !window.webContents.isDestroyed()
  )
}
