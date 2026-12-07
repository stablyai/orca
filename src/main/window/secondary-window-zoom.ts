import { ipcMain, type BrowserWindow } from 'electron'
import {
  clampUIZoomLevel,
  type UIZoomDirection
} from '../../shared/app-lifecycle/windows/ui-zoom-level'
import { normalizeTerminalShortcutPolicy } from '../../shared/keybindings/effective'
import { keybindingMatchesAction } from '../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from '../../shared/keybindings/types'
import {
  getWindowShortcutActionId,
  nativeZoomCommandMatchesKeybindings,
  windowShortcutActionCapturesTerminal
} from '../../shared/keybindings/window-shortcut-policy'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { mainWindow } from './app-window-registry'

const ZOOM_SHORTCUTS: readonly [KeybindingActionId, UIZoomDirection][] = [
  ['zoom.in', 'in'],
  ['zoom.out', 'out'],
  ['zoom.reset', 'reset']
]

function resolveZoomDirection(
  input: KeybindingInput,
  keybindings: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): UIZoomDirection | null {
  for (const [actionId, direction] of ZOOM_SHORTCUTS) {
    if (keybindingMatchesAction(actionId, input, process.platform, keybindings, options)) {
      return direction
    }
  }
  return null
}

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
  let terminalInputFocused = false
  let floatingTerminalInputFocused = false

  const onTerminalInputFocused = (event: Electron.IpcMainEvent, focused: unknown): void => {
    if (event.sender !== contents) {
      return
    }
    terminalInputFocused = focused === true
  }
  const onFloatingFocus = (event: Electron.IpcMainEvent, state: unknown): void => {
    if (event.sender !== contents) {
      return
    }
    floatingTerminalInputFocused =
      typeof state === 'object' &&
      state !== null &&
      'terminalFocused' in state &&
      state.terminalFocused === true
  }
  const resetFocus = (): void => {
    terminalInputFocused = false
    floatingTerminalInputFocused = false
  }

  if (typeof ipcMain?.on === 'function') {
    ipcMain.on('ui:setTerminalInputFocused', onTerminalInputFocused)
    ipcMain.on('ui:setFloatingFocus', onFloatingFocus)
  }
  contents.on('render-process-gone', resetFocus)
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      resetFocus()
    }
  })

  const getShortcutContext = (): KeybindingMatchOptions => ({
    context: terminalInputFocused || floatingTerminalInputFocused ? 'terminal' : 'app',
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      nativeSettings?.getSettings().terminalShortcutPolicy
    )
  })

  contents.on('before-input-event', (event, input) => {
    if (event.defaultPrevented || input.type !== 'keyDown') {
      return
    }
    const shortcutContext = getShortcutContext()
    const direction = resolveZoomDirection(input, getKeybindings?.(), shortcutContext)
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

  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    resetFocus()
    if (typeof ipcMain?.removeListener === 'function') {
      ipcMain.removeListener('ui:setTerminalInputFocused', onTerminalInputFocused)
      ipcMain.removeListener('ui:setFloatingFocus', onFloatingFocus)
    }
  }
}
