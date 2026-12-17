import type { WebContents } from 'electron'
import { mainWindowWebContents, senderIs, windowOfSender } from '../../window/app-window-registry'
import { isFullTrustRendererSender } from './main-renderer-sender-trust'

/** Orca's own app windows; webviews, guests and other windows never qualify. */
export function isOrcaAppWindowRenderer(sender: WebContents): boolean {
  if (sender.isDestroyed() || sender.getType() !== 'window') {
    return false
  }
  return windowOfSender(sender) !== null || isFullTrustRendererSender(sender)
}

/**
 * The main window owns the close guards and unsaved work, so it must prepare any restart itself:
 * a companion or secondary window's request is handed to it. 'restart' means main restarts now.
 */
export function routeAppRestartRequest(
  sender: WebContents,
  chunkRecovery?: { id: string; requesterId: number }
): 'restart' | 'handed-to-main-window' {
  if (!isOrcaAppWindowRenderer(sender)) {
    throw new Error('Unauthorized app restart request')
  }
  if (senderIs(sender, 'main')) {
    return 'restart'
  }
  const mainWindowRenderer = mainWindowWebContents()
  if (!mainWindowRenderer) {
    return 'restart'
  }
  if (chunkRecovery) {
    mainWindowRenderer.send('app:restartRequested', chunkRecovery)
  } else {
    mainWindowRenderer.send('app:restartRequested')
  }
  return 'handed-to-main-window'
}
