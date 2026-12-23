import type { BrowserWindow } from 'electron'
import {
  stepUIZoomLevel,
  type UIZoomDirection
} from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { installRendererFocusMirror } from './renderer-focus-mirror'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../shared/keybindings/modifier-double-tap-detector'
import {
  matchesQuitShortcut,
  textInputOwnsComposition
} from '../../shared/keybindings/text-input-shortcut-policy'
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
export function installCompanionWindowInputRouting(
  window: BrowserWindow,
  {
    getKeybindings,
    nativeSettings
  }: {
    getKeybindings?: () => KeybindingOverrides | undefined
    nativeSettings: NativeSettingsProjection | null
  }
): () => void {
  const focus = installRendererFocusMirror(window.webContents)
  window.webContents.on('render-process-gone', focus.reset)
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      focus.reset()
    }
  })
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
    const terminal = !detected && focus.isTerminalInputFocused()
    if (
      matchesQuitShortcut(chord, process.platform, bindings, {
        context: terminal ? 'terminal' : 'app',
        terminalShortcutPolicy: terminal
          ? nativeSettings?.getSettings().terminalShortcutPolicy
          : undefined
      })
    ) {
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
  return focus.dispose
}
