import type { WebContents } from 'electron'
import { hasFullTrustWindow, windowOfSender } from '../../window/app-window-registry'

export type MainRendererSender = Pick<WebContents, 'id' | 'isDestroyed' | 'getType' | 'getURL'>

/** True for a renderer of a registered full-trust app window. */
export function isTrustedMainRendererSender(sender: MainRendererSender): boolean {
  if (sender.isDestroyed() || sender.getType() !== 'window') {
    return false
  }
  if (hasFullTrustWindow()) {
    return windowOfSender(sender)?.trust === 'full'
  }

  const rendererUrl = process.env.ELECTRON_RENDERER_URL
  if (!rendererUrl) {
    // Packaged builds trust only registered full windows, never arbitrary file:// documents.
    return false
  }
  try {
    return new URL(sender.getURL()).origin === new URL(rendererUrl).origin
  } catch {
    return false
  }
}
