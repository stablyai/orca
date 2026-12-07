import type { BrowserWindow } from 'electron'
import { clampUIZoomLevel } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import { normalizeTerminalShortcutPolicy } from '../../shared/keybindings/effective'
import type { KeybindingMatchOptions, KeybindingOverrides } from '../../shared/keybindings/types'
import {
  getWindowShortcutActionId,
  nativeZoomCommandMatchesKeybindings,
  windowShortcutActionCapturesTerminal
} from '../../shared/keybindings/window-shortcut-policy'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { mainWindow } from './app-window-registry'
import { resolveZoomShortcutDirection } from './companion-window-zoom'
import { installRendererFocusMirror } from './renderer-focus-mirror'

/** Main window's live zoom level when loaded, else its persisted UI zoom setting. */
export function resolveMainWindowZoomLevel(
  nativeSettings: NativeSettingsProjection | null
): number {
  const main = mainWindow()
  if (
    main &&
    !main.isDestroyed() &&
    !main.webContents.isDestroyed() &&
    typeof main.webContents.getZoomLevel === 'function' &&
    (typeof main.webContents.isLoadingMainFrame !== 'function' ||
      !main.webContents.isLoadingMainFrame())
  ) {
    const live = main.webContents.getZoomLevel()
    if (Number.isFinite(live)) {
      return clampUIZoomLevel(live)
    }
  }
  return clampUIZoomLevel(nativeSettings?.getUI().uiZoomLevel ?? 0)
}

/** Route keyboard and native zoom gestures in secondary full windows to that window's renderer. */
export function installSecondaryFullWindowZoomRouting(
  window: BrowserWindow,
  options: {
    nativeSettings: NativeSettingsProjection | null
    getKeybindings?: () => KeybindingOverrides | undefined
  }
): () => void {
  const { nativeSettings, getKeybindings } = options
  const contents = window.webContents
  const focusMirror = installRendererFocusMirror(contents)

  contents.on('render-process-gone', focusMirror.reset)
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      focusMirror.reset()
    }
  })

  const getShortcutContext = (): KeybindingMatchOptions => ({
    context:
      focusMirror.isTerminalInputFocused() || focusMirror.isFloatingTerminalInputFocused()
        ? 'terminal'
        : 'app',
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      nativeSettings?.getSettings().terminalShortcutPolicy
    )
  })

  contents.on('before-input-event', (event, input) => {
    if (event.defaultPrevented || input.type !== 'keyDown') {
      return
    }
    const shortcutContext = getShortcutContext()
    const direction = resolveZoomShortcutDirection(input, getKeybindings?.(), shortcutContext)
    if (!direction) {
      return
    }
    event.preventDefault()
    const action = { type: 'zoom', direction } as const
    if (
      shortcutContext.context === 'terminal' &&
      shortcutContext.terminalShortcutPolicy === 'orca-first' &&
      windowShortcutActionCapturesTerminal(action)
    ) {
      const actionId = getWindowShortcutActionId(action)
      if (actionId) {
        contents.send('ui:terminalShortcutCaptured', { actionId })
      }
    }
    contents.send('terminal:zoom', direction)
  })

  contents.on('zoom-changed', (event, zoomDirection) => {
    if (zoomDirection !== 'in' && zoomDirection !== 'out') {
      return
    }
    if (
      !nativeZoomCommandMatchesKeybindings(
        zoomDirection,
        process.platform,
        getKeybindings?.(),
        getShortcutContext()
      )
    ) {
      return
    }
    event.preventDefault()
    contents.send('terminal:zoom', zoomDirection)
  })

  return focusMirror.dispose
}
