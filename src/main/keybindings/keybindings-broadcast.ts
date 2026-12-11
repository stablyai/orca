import type { KeybindingFileSnapshot } from '../../shared/keybindings/types'
import { broadcastToAppWindows } from '../window/broadcast-to-app-windows'
import { refreshGrabShortcutPolicies } from '../browser/guest-lifecycle/input/shortcuts/browser-guest-grab-shortcuts'
import { rebuildAppMenu } from '../menu/register-app-menu'

export function broadcastKeybindingsChanged(snapshot: KeybindingFileSnapshot): void {
  broadcastToAppWindows('keybindings:changed', [snapshot], {
    onError: (error) => {
      console.error('[keybindings] Failed to send keybindings to a window:', error)
    }
  })
  // Each consumer refreshes on its own, so one failing cannot leave the other stale.
  try {
    refreshGrabShortcutPolicies()
  } catch (error) {
    console.error('[keybindings] Failed to refresh grab shortcut policies:', error)
  }
  try {
    rebuildAppMenu()
  } catch (error) {
    console.error('[keybindings] Failed to rebuild the app menu:', error)
  }
}
