import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import {
  ModifierDoubleTapDetector,
  modifierReleaseMatcher,
  toModifierDoubleTapEvent
} from '../../../shared/keybindings/modifier-double-tap-detector'
import { normalizeTerminalShortcutPolicy } from '../../../shared/keybindings/effective'
import { keybindingMatchesAction } from '../../../shared/keybindings/matching'
import { keyTokenFromInput } from '../../../shared/keybindings/input-key-identities'
import type { KeybindingMatchOptions, KeybindingOverrides } from '../../../shared/keybindings/types'
import {
  getWindowShortcutActionId,
  matchesRecentTabSwitcherChord,
  nativeZoomCommandMatchesKeybindings,
  resolveWindowShortcutAction,
  windowShortcutActionCapturesTerminal,
  type WindowShortcutAction
} from '../../../shared/keybindings/window-shortcut-policy'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { CreateMainWindowOptions } from './main-window-contracts'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import { sendResolvedWindowShortcutAction } from './main-window-shortcut-actions'
import { isMacAppPasteInput } from '../editing/mac-app-paste-input'
import { sendAppMenuPasteRequest } from '../editing/app-menu-paste-request'
import {
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../shared/keybindings/text-input-shortcut-policy'
import { resolveWindowShortcutDispatch } from '../../../shared/keybindings/window-shortcut-dispatch'
import { claimChordForPlugin } from '../../plugins/commands/plugin-chord-claims'

export function installMainWindowShortcutRouting(args: {
  focus: MainWindowFocusLifecycle
  mainWindow: BrowserWindow
  opts?: CreateMainWindowOptions
  nativeSettings: NativeSettingsProjection | null
}): void {
  const { focus, mainWindow, opts, nativeSettings } = args
  const doubleTapDetector = new ModifierDoubleTapDetector()
  const renderer = mainWindow.webContents
  let dictationPress: { releasedBy: ReturnType<typeof modifierReleaseMatcher>; at: number } | null =
    null

  const releaseDictation = (reason: 'release' | 'blur'): void => {
    if (!dictationPress) {
      return
    }
    const { at } = dictationPress
    dictationPress = null
    if (!renderer.isDestroyed()) {
      renderer.send(
        'ui:dictationHold',
        reason === 'blur' ? { type: 'blur' } : { type: 'release', heldMs: performance.now() - at }
      )
    }
  }

  const dispatchResolvedWindowShortcutAction = (
    event: Electron.Event,
    action: WindowShortcutAction,
    options: {
      isAutoRepeat: boolean
      focusedShortcutContext: KeybindingMatchOptions
      input: TextShortcutInput
      keybindings?: KeybindingOverrides
    }
  ): boolean => {
    const { focusedShortcutContext, isAutoRepeat } = options
    const dispatch = resolveWindowShortcutDispatch(action, {
      input: options.input,
      tracksModifierRelease: true,
      isAutoRepeat,
      floatingTerminalInputFocused: focus.isFloatingTerminalInputFocused(),
      floatingPanelFocused: focus.isFloatingPanelFocused(),
      voice: nativeSettings?.getSettings().voice
    })
    if (dispatch === 'pass') {
      return false
    }
    if (dispatch === 'hold' && options.input.doubleTapModifier) {
      if (!dictationPress) {
        dictationPress = {
          releasedBy: modifierReleaseMatcher(options.input.doubleTapModifier, options.input.code),
          at: performance.now()
        }
        renderer.send('ui:dictationHold', { type: 'press' })
      }
      return true
    }
    event.preventDefault()
    if (!isAutoRepeat) {
      mainWindow.webContents.send('ui:windowShortcutConsumed')
    }
    if (dispatch === 'consume') {
      return true
    }
    // Why here: a plugin's key replaces only what Orca would run.
    if (
      claimChordForPlugin({
        action,
        input: options.input,
        keybindings: options.keybindings,
        matchOptions: focusedShortcutContext,
        isAutoRepeat,
        target: mainWindow.webContents
      })
    ) {
      return true
    }
    if (
      focusedShortcutContext.context === 'terminal' &&
      focusedShortcutContext.terminalShortcutPolicy === 'orca-first' &&
      windowShortcutActionCapturesTerminal(action)
    ) {
      mainWindow.webContents.send('ui:terminalShortcutCaptured', {
        actionId: getWindowShortcutActionId(action)
      })
    }

    const preferBrowserAddressBar =
      action.type === 'toggleRightSidebar' &&
      focusedShortcutContext.context !== 'terminal' &&
      keybindingMatchesAction(
        'browser.focusAddressBar',
        options.input,
        process.platform,
        options.keybindings
      )
    sendResolvedWindowShortcutAction(mainWindow, action, opts?.onBeforeReload, {
      preferBrowserAddressBar
    })
    return true
  }

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyUp' && dictationPress?.releasedBy(input)) {
      releaseDictation('release')
    }
    if (event.defaultPrevented) {
      doubleTapDetector.reset()
      return
    }
    if (focus.isShortcutRecorderFocused()) {
      doubleTapDetector.reset()
      return
    }

    if (input.type === 'keyDown' && !app.isPackaged && input.code === 'F12') {
      doubleTapDetector.reset()
      event.preventDefault()
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools()
      } else {
        mainWindow.webContents.openDevTools({ mode: 'undocked' })
      }
      return
    }

    if (isMacAppPasteInput(input)) {
      doubleTapDetector.reset()
      // Chat/terminal panes are not native editable controls; route Cmd+V through Orca paste ownership.
      event.preventDefault()
      sendAppMenuPasteRequest(mainWindow.webContents)
      return
    }

    const keybindings = opts?.getKeybindings?.()
    const terminalShortcutContext: KeybindingMatchOptions = {
      context:
        focus.isTerminalInputFocused() || focus.isFloatingTerminalInputFocused()
          ? 'terminal'
          : 'app',
      terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
        nativeSettings?.getSettings().terminalShortcutPolicy
      )
    }
    const appShortcutContext: KeybindingMatchOptions = {
      context: 'app',
      terminalShortcutPolicy: terminalShortcutContext.terminalShortcutPolicy
    }
    // Read after getKeybindings so predicate and map come from the same committed snapshot.
    const floatingWorkspaceShortcutsActive = opts?.getFloatingWorkspaceShortcutsActive?.() === true

    if (textInputOwnsComposition(input)) {
      doubleTapDetector.reset()
    }

    // Bare modifiers emit no terminal bytes, so raw-stream double taps cannot steal readline input.
    if (!textInputOwnsComposition(input) && (input.type === 'keyDown' || input.type === 'keyUp')) {
      const detected = doubleTapDetector.process(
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
      if (detected) {
        const doubleTapAction = resolveWindowShortcutAction(
          { type: 'keyDown', doubleTapModifier: detected.modifier },
          process.platform,
          keybindings,
          { ...appShortcutContext, floatingWorkspaceShortcutsActive }
        )
        if (
          doubleTapAction &&
          dispatchResolvedWindowShortcutAction(event, doubleTapAction, {
            isAutoRepeat: false,
            focusedShortcutContext: terminalShortcutContext,
            input: { ...input, doubleTapModifier: detected.modifier },
            keybindings
          })
        ) {
          // preventDefault only the emitting keydown so the renderer detector can't also fire for the same gesture.
          return
        }
        // No allowlisted action: let the keydown reach the renderer, whose detector completes and dispatches inline.
      }
    }

    if (
      input.type === 'keyDown' &&
      matchesRecentTabSwitcherChord(input, process.platform, keybindings, terminalShortcutContext)
    ) {
      // Held switchers commit on modifier keyup; preventing keydown can suppress it and strand the overlay.
      return
    }

    // TipTap owns bare Cmd/Ctrl+B and Cmd/Ctrl+K; preserve modifier variants.
    const modForMarkdown = process.platform === 'darwin' ? input.meta : input.control
    if (
      focus.isMarkdownEditorFocused() &&
      modForMarkdown &&
      !input.alt &&
      !input.shift &&
      (process.platform === 'darwin' ? !input.control : !input.meta) &&
      (input.code === 'KeyB' || keyTokenFromInput(input, process.platform) === 'K')
    ) {
      return
    }

    // Allowlist interception so readline control chords reach the PTY.
    const action = resolveWindowShortcutAction(input, process.platform, keybindings, {
      ...terminalShortcutContext,
      floatingWorkspaceShortcutsActive
    })
    if (!action) {
      return
    }

    if (input.type !== 'keyDown') {
      return
    }

    dispatchResolvedWindowShortcutAction(event, action, {
      isAutoRepeat: Boolean(input.isAutoRepeat),
      focusedShortcutContext: terminalShortcutContext,
      input,
      keybindings
    })
  })

  // Reset on focus loss or the next modifier could complete a phantom double tap.
  mainWindow.on('blur', () => {
    doubleTapDetector.reset()
    releaseDictation('blur')
  })

  mainWindow.webContents.on('zoom-changed', (event, zoomDirection) => {
    // Some layouts emit only Electron zoom commands; honor them only while bound.
    if (zoomDirection !== 'in' && zoomDirection !== 'out') {
      return
    }
    if (
      !nativeZoomCommandMatchesKeybindings(
        zoomDirection,
        process.platform,
        opts?.getKeybindings?.(),
        {
          context:
            focus.isTerminalInputFocused() || focus.isFloatingTerminalInputFocused()
              ? 'terminal'
              : 'app',
          terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
            nativeSettings?.getSettings().terminalShortcutPolicy
          )
        }
      )
    ) {
      return
    }
    event.preventDefault()
    mainWindow.webContents.send('terminal:zoom', zoomDirection)
  })
}
