import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import {
  ModifierDoubleTapDetector,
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
import { dictationShortcutMode } from '../../../shared/speech/dictation/dictation-shortcut-mode'
import { matchGridViewShortcut } from '../../../shared/keybindings/grid-view-shortcuts'
import { getGridViewScreen } from '../../ipc/grid-view-state'
import {
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../shared/keybindings/text-input-shortcut-policy'

export function installMainWindowShortcutRouting(args: {
  focus: MainWindowFocusLifecycle
  mainWindow: BrowserWindow
  opts?: CreateMainWindowOptions
  nativeSettings: NativeSettingsProjection | null
}): void {
  const { focus, mainWindow, opts, nativeSettings } = args
  const doubleTapDetector = new ModifierDoubleTapDetector()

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
    if (
      focus.isFloatingTerminalInputFocused() &&
      (action.type === 'toggleLeftSidebar' || action.type === 'toggleRightSidebar')
    ) {
      return false
    }

    const isIndexJump = action.type === 'jumpToWorktreeIndex' || action.type === 'jumpToTabIndex'
    if (isIndexJump && isAutoRepeat) {
      // Renderer index handlers skip repeats; contain them here or raw keys leak to xterm/DOM.
      event.preventDefault()
      return true
    }

    // Floating-panel ownership routes index jumps to its renderer tabs instead of the main workspace.
    if (focus.isFloatingPanelFocused() && isIndexJump) {
      return false
    }

    const capturedTerminalActionId =
      focusedShortcutContext.context === 'terminal' &&
      focusedShortcutContext.terminalShortcutPolicy === 'orca-first' &&
      windowShortcutActionCapturesTerminal(action)
        ? getWindowShortcutActionId(action)
        : null

    // Hold and Auto need renderer keyup; consume only single-keydown toggles in main.
    if (action.type === 'dictationKeyDown') {
      const voiceSettings = nativeSettings?.getSettings().voice
      // No model still forwards: the renderer's startDictation shows the setup toast.
      if (!voiceSettings?.enabled || textInputOwnsComposition(options.input)) {
        return false
      }
      const dictationMode = dictationShortcutMode(voiceSettings)
      // A double tap has no release to hold, so Auto toggles on it.
      const toggles =
        dictationMode === 'toggle' ||
        (dictationMode === 'auto' && options.input.doubleTapModifier !== undefined)
      if (!toggles) {
        return false
      }
      if (isAutoRepeat) {
        event.preventDefault()
        return true
      }
      event.preventDefault()
      if (capturedTerminalActionId) {
        mainWindow.webContents.send('ui:terminalShortcutCaptured', {
          actionId: capturedTerminalActionId
        })
      }
      mainWindow.webContents.send('ui:dictationKeyDown')
      return true
    }

    if (action.type === 'toggleQuickCommandsMenu' && isAutoRepeat) {
      event.preventDefault()
      return true
    }

    event.preventDefault()
    if (capturedTerminalActionId) {
      mainWindow.webContents.send('ui:terminalShortcutCaptured', {
        actionId: capturedTerminalActionId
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
    if (focus.isShortcutRecorderFocused()) {
      return
    }

    if (input.type === 'keyDown' && !app.isPackaged && input.code === 'F12') {
      event.preventDefault()
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools()
      } else {
        mainWindow.webContents.openDevTools({ mode: 'undocked' })
      }
      return
    }

    if (isMacAppPasteInput(input)) {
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
      if (
        detected &&
        matchGridViewShortcut(
          getGridViewScreen(mainWindow.webContents),
          { doubleTapModifier: detected.modifier },
          process.platform,
          keybindings,
          appShortcutContext
        )
      ) {
        // A grid chord remapped to a double tap: replay it into the renderer's key owners, as from a page.
        event.preventDefault()
        mainWindow.webContents.send('ui:browserPageTabShortcut', {
          key: input.key,
          code: input.code,
          alt: false,
          meta: false,
          control: false,
          shift: false,
          doubleTapModifier: detected.modifier
        })
        return
      }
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

    // The grid's chords reach its renderer handler, ahead of worktree history while the grid shows.
    if (
      matchGridViewShortcut(
        getGridViewScreen(mainWindow.webContents),
        input,
        process.platform,
        keybindings,
        terminalShortcutContext
      )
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
  mainWindow.on('blur', () => doubleTapDetector.reset())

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
