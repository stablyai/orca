import type { BrowserWindow } from 'electron'
import { focusedWindow } from './app-window-registry'
import {
  stepUIZoomLevel,
  type UIZoomDirection
} from '../../shared/app-lifecycle/windows/ui-zoom-level'
import { nativeZoomCommandMatchesKeybindings } from '../../shared/keybindings/window-shortcut-policy'
import { keybindingMatchesAction } from '../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingOverrides
} from '../../shared/keybindings/types'

const ZOOM_SHORTCUTS: readonly [KeybindingActionId, UIZoomDirection][] = [
  ['zoom.in', 'in'],
  ['zoom.out', 'out'],
  ['zoom.reset', 'reset']
]

function resolveZoomShortcut(
  input: KeybindingInput,
  keybindings: KeybindingOverrides | undefined
): UIZoomDirection | null {
  // This runs per keydown; inspect only zoom shortcuts.
  for (const [actionId, direction] of ZOOM_SHORTCUTS) {
    if (
      keybindingMatchesAction(actionId, input, process.platform, keybindings, { context: 'app' })
    ) {
      return direction
    }
  }
  return null
}

export function zoomCompanionWindow(window: BrowserWindow, direction: UIZoomDirection): void {
  const contents = window.webContents
  contents.setZoomLevel(stepUIZoomLevel(contents.getZoomLevel(), direction))
}

/** Zoom the focused companion window; false lets menu zoom fall back to the main window. */
export function zoomFocusedCompanionWindow(direction: UIZoomDirection): boolean {
  const focused = focusedWindow()
  if (focused?.trust !== 'companion') {
    return false
  }
  zoomCompanionWindow(focused.window, direction)
  return true
}

/** Popout and Space windows have no renderer shortcut routing, so zoom chords are handled here. */
export function installCompanionWindowZoom(
  window: BrowserWindow,
  getKeybindings?: () => KeybindingOverrides | undefined
): void {
  window.webContents.on('before-input-event', (event, input) => {
    // An earlier listener (the popout's Cmd+V paste) already took this input.
    if (event.defaultPrevented || input.type !== 'keyDown') {
      return
    }
    const direction = resolveZoomShortcut(input, getKeybindings?.())
    if (direction) {
      event.preventDefault()
      zoomCompanionWindow(window, direction)
    }
  })
  window.webContents.on('zoom-changed', (event, direction) => {
    // Ctrl/Cmd+wheel arrives outside keyboard input routing.
    if (
      (direction === 'in' || direction === 'out') &&
      nativeZoomCommandMatchesKeybindings(direction, process.platform, getKeybindings?.(), {
        context: 'app'
      })
    ) {
      event.preventDefault()
      zoomCompanionWindow(window, direction)
    }
  })
}
