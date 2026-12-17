import type { BrowserWindow } from 'electron'
import {
  stepUIZoomLevel,
  type UIZoomDirection
} from '../../shared/app-lifecycle/windows/ui-zoom-level'
import { keybindingMatchesAction } from '../../shared/keybindings/matching'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../shared/keybindings/modifier-double-tap-detector'
import { textInputOwnsComposition } from '../../shared/keybindings/text-input-shortcut-policy'
import { quitFromShortcut } from './main-window/main-window-shortcut-actions'
import { nativeZoomCommandMatchesKeybindings } from '../../shared/keybindings/window-shortcut-policy'
import { resolveZoomShortcutDirection as resolvePlatformZoomShortcutDirection } from '../../shared/keybindings/zoom-shortcut-direction'
import type {
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from '../../shared/keybindings/types'

export function resolveZoomShortcutDirection(
  input: KeybindingInput,
  keybindings: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions = { context: 'app' }
): UIZoomDirection | null {
  return resolvePlatformZoomShortcutDirection(input, process.platform, keybindings, options)
}

export function zoomCompanionWindow(window: BrowserWindow, direction: UIZoomDirection): void {
  const contents = window.webContents
  contents.setZoomLevel(stepUIZoomLevel(contents.getZoomLevel(), direction))
}

/** Popout and Space windows have no renderer shortcut routing, so handle zoom and Quit here. */
export function installCompanionWindowZoom(
  window: BrowserWindow,
  getKeybindings?: () => KeybindingOverrides | undefined
): void {
  const doubleTap = new ModifierDoubleTapDetector()
  window.on('blur', () => doubleTap.reset())
  window.webContents.on('before-input-event', (event, input) => {
    if (event.defaultPrevented || textInputOwnsComposition(input)) {
      doubleTap.reset()
      return
    }
    if (input.type !== 'keyDown' && input.type !== 'keyUp') {
      return
    }
    const detected = doubleTap.process(
      toModifierDoubleTapEvent({ ...input, type: input.type }),
      Date.now()
    )
    if (input.type !== 'keyDown') {
      return
    }
    const bindings = getKeybindings?.()
    const chord = detected ? { doubleTapModifier: detected.modifier } : input
    if (keybindingMatchesAction('app.quit', chord, process.platform, bindings)) {
      event.preventDefault()
      if (!input.isAutoRepeat) {
        quitFromShortcut()
      }
      return
    }
    const direction = resolveZoomShortcutDirection(input, bindings)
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
