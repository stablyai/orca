import type { WebContents } from 'electron'
import { hasFullTrustWindow, windowOfSender } from '../../window/app-window-registry'

export type FullTrustRendererSender = Pick<WebContents, 'id' | 'isDestroyed' | 'getType' | 'getURL'>

/** Artifact row actions disclose a local source path and can publish the file. */
export function assertArtifactUpdateSender(sender: FullTrustRendererSender, method: string): void {
  if (
    (method === 'artifacts.resolveUpdateSource' || method === 'artifacts.updateSelected') &&
    !isFullTrustRendererSender(sender)
  ) {
    throw new Error('Artifact updates require an Orca desktop window.')
  }
}

/** True for a renderer of any registered full-trust app window (main, workspace, project, tab). */
export function isFullTrustRendererSender(sender: FullTrustRendererSender): boolean {
  if (sender.isDestroyed() || sender.getType() !== 'window') {
    return false
  }
  // A registered window is trusted by its kind alone, so the dev fallback can never admit a companion.
  const entry = windowOfSender(sender)
  if (entry) {
    return entry.trust === 'full'
  }
  if (hasFullTrustWindow()) {
    return false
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
