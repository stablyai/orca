import type { WebContents } from 'electron'
import { isDashboardPopoutRenderer } from '../../window/dashboard-popout-window'
import { isWorkspaceSpaceWindowRenderer } from '../../window/workspace-space-window'
import { getTrustedUIRendererWebContents, isTrustedUIRenderer } from '../ui'

/** Orca's own app windows; webviews, guests and other windows never qualify. */
export function isOrcaAppWindowRenderer(sender: WebContents): boolean {
  return (
    isTrustedUIRenderer(sender) ||
    isWorkspaceSpaceWindowRenderer(sender) ||
    isDashboardPopoutRenderer(sender)
  )
}

/**
 * The main window owns the close guards and unsaved work, so it must prepare any restart itself:
 * a space or pop-out window's request is handed to it. 'restart' means main restarts now.
 */
export function routeAppRestartRequest(sender: WebContents): 'restart' | 'handed-to-main-window' {
  if (isTrustedUIRenderer(sender)) {
    return 'restart'
  }
  if (!isOrcaAppWindowRenderer(sender)) {
    throw new Error('Unauthorized app restart request')
  }
  const mainWindowRenderer = getTrustedUIRendererWebContents()
  if (!mainWindowRenderer) {
    return 'restart'
  }
  mainWindowRenderer.send('app:restartRequested')
  return 'handed-to-main-window'
}
