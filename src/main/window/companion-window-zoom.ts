import type { BrowserWindow } from 'electron'
import {
  stepUIZoomLevel,
  type UIZoomDirection
} from '../../shared/app-lifecycle/windows/ui-zoom-level'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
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

/** Popout, Space and Activity windows have no renderer shortcut routing, so zoom chords are caught here. */
export function installCompanionWindowZoom(
  window: BrowserWindow,
  getKeybindings?: () => KeybindingOverrides | undefined,
  zoom: (direction: UIZoomDirection) => void = (direction) => zoomCompanionWindow(window, direction)
): void {
  const doubleTapDetector = new ModifierDoubleTapDetector()
  window.on('blur', () => doubleTapDetector.reset())
  window.webContents.on('before-input-event', (event, input) => {
    // An earlier listener (the popout's Cmd+V paste) already took this input.
    if (event.defaultPrevented) {
      doubleTapDetector.reset()
      return
    }
    const { type } = input
    if (type !== 'keyDown' && type !== 'keyUp') {
      return
    }
    // Composition breaks a gesture, but a zoom chord on a dead key still zooms.
    const composing = textInputOwnsComposition(input)
    if (composing) {
      doubleTapDetector.reset()
    }
    const detected = composing
      ? null
      : doubleTapDetector.process(toModifierDoubleTapEvent({ ...input, type }), Date.now())
    if (type !== 'keyDown') {
      return
    }
    const direction = resolveZoomShortcutDirection(
      detected ? { doubleTapModifier: detected.modifier } : input,
      getKeybindings?.()
    )
    if (direction) {
      event.preventDefault()
      zoom(direction)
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
      zoom(direction)
    }
  })
}
