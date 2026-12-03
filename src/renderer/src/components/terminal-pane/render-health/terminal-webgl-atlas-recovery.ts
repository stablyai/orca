import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { verifyPaneWebglAtlasIntegrity } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-integrity'

// Allow time for the PTY round trip and image-chip repaint before spending the single atlas check.
const IMAGE_PASTE_ATLAS_CHECK_DELAY_MS = 500

export function scheduleImagePasteWebglAtlasRecovery(
  manager: PaneManager | null,
  target: ManagedPane
): void {
  manager?.forEachInternalPane((pane) => {
    if (pane.terminal !== target.terminal) {
      return false
    }
    if (pane.webglAddon) {
      globalThis.setTimeout(
        () => verifyPaneWebglAtlasIntegrity(pane, 'image-paste'),
        IMAGE_PASTE_ATLAS_CHECK_DELAY_MS
      )
    }
    return true
  })
}
