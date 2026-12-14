import type { BrowserWindow, Event as ElectronEvent, Input } from 'electron'
import { clampUIZoomLevel } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import { normalizeTerminalShortcutPolicy } from '../../shared/keybindings/effective'
import type { KeybindingMatchOptions, KeybindingOverrides } from '../../shared/keybindings/types'
import { nativeZoomCommandMatchesKeybindings } from '../../shared/keybindings/window-shortcut-policy'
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

/** Route native wheel/pinch zoom commands in secondary full windows without intercepting keydowns in main. */
export function installSecondaryFullWindowZoomRouting(
  window: BrowserWindow,
  options: {
    nativeSettings: NativeSettingsProjection | null
    getKeybindings?: () => KeybindingOverrides | undefined
  }
): () => void {
  const { nativeSettings, getKeybindings } = options
  const contents = window.webContents
  let sandboxedFrameBeforeInputAttached = false

  const getShortcutContext = (): KeybindingMatchOptions => ({
    context:
      focusMirror.isTerminalInputFocused() || focusMirror.isFloatingTerminalInputFocused()
        ? 'terminal'
        : 'app',
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      nativeSettings?.getSettings().terminalShortcutPolicy
    )
  })

  // Sandboxed iframes (chat visuals, HTML previews, notebook outputs) isolate keydowns from the outer window;
  // attach before-input-event only while one holds focus so normal typing runs with zero main listeners.
  const onSandboxedFrameBeforeInput = (event: ElectronEvent, input: Input): void => {
    if (input.type !== 'keyDown' || focusMirror.isShortcutRecorderFocused()) {
      return
    }
    const direction = resolveZoomShortcutDirection(input, getKeybindings?.(), {
      context: 'app',
      terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
        nativeSettings?.getSettings().terminalShortcutPolicy
      )
    })
    if (!direction) {
      return
    }
    event.preventDefault()
    contents.send('terminal:zoom', direction)
  }

  const syncSandboxedFrameBeforeInput = (focused: boolean): void => {
    if (focused === sandboxedFrameBeforeInputAttached) {
      return
    }
    sandboxedFrameBeforeInputAttached = focused
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) {
      return
    }
    if (focused) {
      contents.on('before-input-event', onSandboxedFrameBeforeInput)
    } else if (typeof contents.removeListener === 'function') {
      contents.removeListener('before-input-event', onSandboxedFrameBeforeInput)
    }
  }

  const focusMirror = installRendererFocusMirror(contents, {
    onSandboxedFrameFocusChange: syncSandboxedFrameBeforeInput
  })

  // A titlebar drag never reaches the page, so tell it to release terminal focus (Cmd+= back to UI zoom).
  const onWillMove = (): void => {
    if (focusMirror.isTerminalInputFocused() && !contents.isDestroyed()) {
      contents.send('window:will-move')
    }
  }
  window.on('will-move', onWillMove)

  contents.on('render-process-gone', focusMirror.reset)
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      focusMirror.reset()
    }
  })

  // Keyboard zoom shortcuts run in the secondary window's renderer; main handles wheel/pinch and sandboxed iframes.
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

  return () => {
    window.removeListener('will-move', onWillMove)
    focusMirror.dispose()
  }
}
