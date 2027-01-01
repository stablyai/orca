import type { BrowserWindow, Event as ElectronEvent, Input } from 'electron'
import { clampUIZoomLevel } from '#shared/app-lifecycle/windows/ui-zoom-level'
import {
  normalizeTerminalFirstShortcutExceptions,
  normalizeTerminalShortcutPolicy
} from '#shared/keybindings/effective'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import {
  textInputOwnsComposition,
  type TextShortcutInput
} from '#shared/keybindings/text-input-shortcut-policy'
import type { KeybindingMatchOptions, KeybindingOverrides } from '#shared/keybindings/types'
import { resolveWindowShortcutDispatch } from '#shared/keybindings/window-shortcut-dispatch'
import {
  matchesRecentTabSwitcherChord,
  nativeZoomCommandMatchesKeybindings,
  resolveWindowShortcutAction,
  type WindowShortcutAction
} from '#shared/keybindings/window-shortcut-policy'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { mainWindow } from './app-window-registry'
import { sendResolvedWindowShortcutAction } from './main-window/main-window-shortcut-actions'
import { resolveZoomShortcutDirection } from './companion-window-zoom'
import { installRendererFocusMirror, rendererKeybindings } from './renderer-focus-mirror'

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

/** Route native wheel/pinch zoom and shortcuts isolated inside sandboxed frames. */
export function installSecondaryFullWindowInputRouting(
  window: BrowserWindow,
  options: {
    nativeSettings: NativeSettingsProjection | null
    getKeybindings?: () => KeybindingOverrides | undefined
  }
): () => void {
  const { nativeSettings, getKeybindings } = options
  const contents = window.webContents
  const sandboxedFrameDoubleTapDetector = new ModifierDoubleTapDetector()
  let sandboxedFrameBeforeInputAttached = false

  const getShortcutContext = (): KeybindingMatchOptions => ({
    context:
      focusMirror.isTerminalInputFocused() || focusMirror.isFloatingTerminalInputFocused()
        ? 'terminal'
        : 'app',
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      nativeSettings?.getSettings().terminalShortcutPolicy
    ),
    terminalFirstShortcutExceptions: normalizeTerminalFirstShortcutExceptions(
      nativeSettings?.getSettings().terminalFirstShortcutExceptions
    )
  })

  // Force reload stays with the page or browser pane.
  const dispatchSandboxedFrameAction = (
    event: ElectronEvent,
    action: WindowShortcutAction,
    input: TextShortcutInput,
    isAutoRepeat: boolean
  ): boolean => {
    if (action.type === 'forceReload') {
      return false
    }
    const dispatch = resolveWindowShortcutDispatch(action, {
      input,
      isAutoRepeat,
      floatingTerminalInputFocused: focusMirror.isFloatingTerminalInputFocused(),
      floatingPanelFocused: focusMirror.isFloatingPanelFocused(),
      voice: nativeSettings?.getSettings().voice
    })
    if (dispatch === 'pass') {
      return false
    }
    event.preventDefault()
    if (dispatch === 'dispatch') {
      sendResolvedWindowShortcutAction(window, action)
    }
    return true
  }

  // Sandboxed iframes (chat visuals, HTML previews, notebook outputs) isolate keydowns from the outer window;
  // attach before-input-event only while one holds focus so normal typing runs with zero main listeners.
  const onSandboxedFrameBeforeInput = (event: ElectronEvent, input: Input): void => {
    if (event.defaultPrevented) {
      sandboxedFrameDoubleTapDetector.reset()
      return
    }
    if (input.type !== 'keyDown' && input.type !== 'keyUp') {
      return
    }
    if (focusMirror.isShortcutRecorderFocused() || textInputOwnsComposition(input)) {
      sandboxedFrameDoubleTapDetector.reset()
      return
    }
    const detected = sandboxedFrameDoubleTapDetector.process(
      toModifierDoubleTapEvent({
        type: input.type,
        code: input.code,
        key: input.key,
        shift: input.shift,
        control: input.control,
        alt: input.alt,
        meta: input.meta,
        isAutoRepeat: input.isAutoRepeat
      }),
      Date.now()
    )
    if (input.type !== 'keyDown') {
      return
    }
    const keybindings = rendererKeybindings(contents, getKeybindings?.())
    const matchOptions: KeybindingMatchOptions = {
      context: 'app',
      terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
        nativeSettings?.getSettings().terminalShortcutPolicy
      ),
      terminalFirstShortcutExceptions: normalizeTerminalFirstShortcutExceptions(
        nativeSettings?.getSettings().terminalFirstShortcutExceptions
      )
    }
    if (detected) {
      const doubleTapAction = resolveWindowShortcutAction(
        { type: 'keyDown', doubleTapModifier: detected.modifier },
        process.platform,
        keybindings,
        matchOptions
      )
      if (
        doubleTapAction &&
        dispatchSandboxedFrameAction(
          event,
          doubleTapAction,
          { ...input, doubleTapModifier: detected.modifier },
          false
        )
      ) {
        return
      }
    }
    const direction = resolveZoomShortcutDirection(input, keybindings, matchOptions)
    if (direction) {
      event.preventDefault()
      contents.send('terminal:zoom', direction)
      return
    }
    // Held switchers commit on modifier keyup, which the outer renderer never sees here; same as the main window.
    if (matchesRecentTabSwitcherChord(input, process.platform, keybindings, matchOptions)) {
      return
    }
    const action = resolveWindowShortcutAction(input, process.platform, keybindings, matchOptions)
    if (action) {
      dispatchSandboxedFrameAction(event, action, input, input.isAutoRepeat)
    }
  }

  const syncSandboxedFrameBeforeInput = (focused: boolean): void => {
    if (focused === sandboxedFrameBeforeInputAttached) {
      return
    }
    sandboxedFrameDoubleTapDetector.reset()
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
  const onBlur = (): void => sandboxedFrameDoubleTapDetector.reset()
  window.on('will-move', onWillMove)
  window.on('blur', onBlur)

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
    window.removeListener('blur', onBlur)
    focusMirror.dispose()
  }
}
