import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type {
  KeybindingInput,
  KeybindingActionId,
  KeybindingMatchOptions,
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '../../../../../../shared/keybindings/types'
import {
  encodeModifyOtherKeysEnter,
  encodeTerminalCtrlEnter,
  encodeTerminalShiftEnter,
  TERMINAL_CTRL_BACKSPACE_INPUT,
  TERMINAL_WINDOWS_CMD_CTRL_BACKSPACE_INPUT
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'
import type { WindowsShiftEnterEncoding } from './terminal-windows-shift-enter'
import type { CtrlDeleteEncoding } from './terminal-ctrl-delete'
import { encodeCommandArrow, type KittyCmdArrowEncoding } from './terminal-command-arrow'
import {
  resolveTerminalOptionShortcutAction,
  type MacOptionAsAlt
} from './terminal-option-shortcut-policy'
import type { OptionKeyLocationState } from '../../../../lib/keyboard-layout/option-key-location-state'
import type { TerminalOptionKittyRelease } from './terminal-option-kitty-release'
import type { PaneResizeDirection } from '../../../../lib/pane-manager/pane-layout/pane-split-nudge'

export type TerminalShortcutEvent = {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
  isComposing?: boolean
  keyCode?: number
  getModifierState?: (key: string) => boolean
}

// Terminal L3 and floating-panel L2 share closePane/tab.close aliasing so both close the active pane under the caller’s priority policy.
export function isTerminalPaneCloseChord(
  event: KeybindingInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined,
  closePaneOptions?: KeybindingMatchOptions,
  tabCloseOptions?: KeybindingMatchOptions
): boolean {
  return (
    keybindingMatchesAction('terminal.closePane', event, platform, keybindings, closePaneOptions) ||
    keybindingMatchesAction('tab.close', event, platform, keybindings, tabCloseOptions)
  )
}

export type TerminalShortcutAction =
  | { type: 'copySelection' }
  | { type: 'selectAll' }
  | { type: 'toggleSearch' }
  | { type: 'clearActivePane' }
  | { type: 'focusPane'; direction: 'next' | 'previous' }
  | { type: 'equalizePaneSizes' }
  | { type: 'resizeActivePane'; direction: PaneResizeDirection }
  | { type: 'toggleExpandActivePane' }
  | { type: 'setTitle' }
  | { type: 'clearPaneTitle' }
  | { type: 'copySessionId' }
  | { type: 'closeActivePane' }
  | { type: 'splitActivePane'; direction: 'vertical' | 'horizontal' }
  | { type: 'scrollViewport'; position: 'top' | 'bottom' }
  | {
      type: 'sendInput'
      data: string
      optionKittyRelease?: TerminalOptionKittyRelease
      consumeOptionKeyUp?: boolean
    }
  | { type: 'trackNativeOptionDeadKey' }
  | { type: 'switchInputSource' }

const TERMINAL_RESIZE_PANE_ACTIONS: readonly (readonly [
  KeybindingActionId,
  PaneResizeDirection
])[] = [
  ['terminal.resizePaneLeft', 'left'],
  ['terminal.resizePaneRight', 'right'],
  ['terminal.resizePaneUp', 'up'],
  ['terminal.resizePaneDown', 'down']
]

/** Resolve platform-aware Orca shortcuts and byte fallbacks before xterm encoding. */
export function resolveTerminalShortcutAction(
  event: TerminalShortcutEvent,
  isMac: boolean,
  macOptionAsAlt: MacOptionAsAlt = 'false',
  optionKeyLocations: OptionKeyLocationState = 0,
  isWindows: boolean = false,
  keybindings?: KeybindingOverrides,
  // Why: lazy so local ConPTY lookup runs only for Ctrl/Alt+Arrow and Ctrl+Enter.
  isLocalWindowsConptyPane?: () => boolean,
  // Why: exact flags distinguish ordinary kitty negotiation from report-all mode.
  getKittyKeyboardFlagsActivePane?: () => number,
  // Why: composition is the difference between event.key and the current layout with Option absent.
  layoutCharacterForCode?: (code: string, shifted: boolean) => string | undefined,
  // Why: lazy so agent-state lookup for the pane's Windows encoding runs only on Shift+Enter, not every keystroke.
  getWindowsShiftEnterEncoding?: () => WindowsShiftEnterEncoding,
  // Why: keybindings follow the client OS, but byte protocols follow the PTY host — they differ for macOS clients on Windows runtimes.
  isWindowsTerminalHost: () => boolean = () => isWindows,
  // Why: terminal-first yields editing and TUI chords before xterm encodes them.
  terminalShortcutPolicy: TerminalShortcutPolicy = 'orca-first',
  // Why: query-only Droid/Grok consumers need CSI-u even when the live kitty flags remain inactive.
  hasCtrlEnterCsiUAuthority?: () => boolean,
  // Why: pi arms modifyOtherKeys when its kitty query goes unanswered; see encodeModifyOtherKeysEnter.
  getModifyOtherKeysActivePane?: () => number,
  // Why: vim/nano treat ESC d as Escape + d, so a non-agent full-screen app keeps xterm's CSI 3;3~.
  isActivePaneNonAgentFullScreen?: () => boolean,
  // Why: cmd.exe echoes \x17 literally and expects \x08 (ConPTY Ctrl+VK_BACK) for Ctrl+Backspace (#40325).
  isWindowsCmdPromptPane?: () => boolean,
  // Why: lazy so the pane's agent lookup runs only on Ctrl+Delete.
  getActivePaneCtrlDeleteEncoding?: () => CtrlDeleteEncoding | null,
  // Why: lazy so the pane's agent lookup runs only on Cmd+Left/Right under kitty flags.
  getActivePaneKittyCmdArrowEncoding?: () => KittyCmdArrowEncoding | null
): TerminalShortcutAction | null {
  const platform: NodeJS.Platform = isMac ? 'darwin' : isWindows ? 'win32' : 'linux'
  const matchOptions: KeybindingMatchOptions = { context: 'terminal', terminalShortcutPolicy }
  const matches = (action: KeybindingActionId): boolean =>
    keybindingMatchesAction(action, event, platform, keybindings, matchOptions)

  // Why: capture this chord even on repeat without blocking the OS default input-source switch.
  if (matches('terminal.switchInputSource')) {
    return { type: 'switchInputSource' }
  }

  // Retain copy/select-all ownership through repeat and keyup so Kitty cannot leak their lifecycle into the PTY.
  if (matches('terminal.selectAll')) {
    return { type: 'selectAll' }
  }

  if (matches('terminal.copySelection')) {
    return { type: 'copySelection' }
  }

  if (matches('terminal.copySessionId')) {
    return { type: 'copySessionId' }
  }

  // Why: held keys keep nudging the divider, so resize matches on repeat too.
  for (const [action, direction] of TERMINAL_RESIZE_PANE_ACTIONS) {
    if (matches(action)) {
      return { type: 'resizeActivePane', direction }
    }
  }

  if (!event.repeat) {
    if (matches('terminal.search')) {
      return { type: 'toggleSearch' }
    }

    if (matches('terminal.clear')) {
      return { type: 'clearActivePane' }
    }

    if (matches('terminal.focusPreviousPane')) {
      return { type: 'focusPane', direction: 'previous' }
    }

    if (matches('terminal.focusNextPane')) {
      return { type: 'focusPane', direction: 'next' }
    }

    if (matches('terminal.equalizePaneSizes')) {
      return { type: 'equalizePaneSizes' }
    }

    if (matches('terminal.expandPane')) {
      return { type: 'toggleExpandActivePane' }
    }

    if (matches('terminal.setTitle')) {
      return { type: 'setTitle' }
    }

    if (matches('terminal.clearPaneTitle')) {
      return { type: 'clearPaneTitle' }
    }

    // Treat remapped terminal-scope tab.close as pane close; floating L2 defers so splits never close the whole tab.
    if (isTerminalPaneCloseChord(event, platform, keybindings, matchOptions, matchOptions)) {
      return { type: 'closeActivePane' }
    }

    if (matches('terminal.splitRight')) {
      return { type: 'splitActivePane', direction: 'vertical' }
    }

    if (matches('terminal.splitDown')) {
      return { type: 'splitActivePane', direction: 'horizontal' }
    }
  }

  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    event.shiftKey &&
    event.key === 'Enter'
  ) {
    // Why: negotiated KKP is authoritative everywhere; trusted pane evidence also preserves Droid's Windows encoding without KKP.
    const windowsHost = isWindowsTerminalHost()
    const hasTrustedWindowsCsiU = windowsHost && getWindowsShiftEnterEncoding?.() === 'csi-u'
    // Why: CSI-u is application input, not universal; without trusted Windows evidence, require active KKP negotiation.
    const canSendCsiU = hasTrustedWindowsCsiU || (getKittyKeyboardFlagsActivePane?.() ?? 0) > 0
    return {
      type: 'sendInput',
      data: encodeTerminalShiftEnter({
        canSendCsiU,
        modifyOtherKeys: getModifyOtherKeysActivePane?.() ?? 0
      })
    }
  }

  if (
    !event.metaKey &&
    !event.ctrlKey &&
    event.altKey &&
    !event.shiftKey &&
    event.key === 'Enter' &&
    (getKittyKeyboardFlagsActivePane?.() ?? 0) === 0
  ) {
    // Why: without modifyOtherKeys, xterm's own `ESC CR` stays the Alt+Enter encoding.
    const data = encodeModifyOtherKeysEnter(getModifyOtherKeysActivePane?.() ?? 0, 3)
    if (data) {
      return { type: 'sendInput', data }
    }
  }

  if (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === 'Enter'
  ) {
    const localWindowsConpty = isLocalWindowsConptyPane?.() === true
    // Why: preserve query-only TUI chords elsewhere; local ConPTY shells require negotiation or trusted consumer evidence (#12329).
    const canSendCsiU =
      !localWindowsConpty ||
      (getKittyKeyboardFlagsActivePane?.() ?? 0) > 0 ||
      hasCtrlEnterCsiUAuthority?.() === true
    return {
      type: 'sendInput',
      data: encodeTerminalCtrlEnter(canSendCsiU)
    }
  }

  if (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === 'Backspace'
  ) {
    return {
      type: 'sendInput',
      data:
        isWindowsCmdPromptPane?.() && (getKittyKeyboardFlagsActivePane?.() ?? 0) === 0
          ? TERMINAL_WINDOWS_CMD_CTRL_BACKSPACE_INPUT
          : TERMINAL_CTRL_BACKSPACE_INPUT
    }
  }

  if (isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    if (event.key === 'Backspace') {
      return { type: 'sendInput', data: '\x15' }
    }
    if (event.key === 'Delete') {
      return { type: 'sendInput', data: '\x0b' }
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const kittyFlags = getKittyKeyboardFlagsActivePane?.() ?? 0
      const data = encodeCommandArrow(event.key, kittyFlags, getActivePaneKittyCmdArrowEncoding)
      return { type: 'sendInput', data }
    }
    // Why: macOS users expect Cmd+↑/↓ to scroll scrollback, not write escape bytes to the shell.
    if (event.key === 'ArrowUp') {
      return { type: 'scrollViewport', position: 'top' }
    }
    if (event.key === 'ArrowDown') {
      return { type: 'scrollViewport', position: 'bottom' }
    }
  }

  if (
    !event.metaKey &&
    !event.ctrlKey &&
    event.altKey &&
    !event.shiftKey &&
    (event.key === 'Backspace' ||
      (isMac &&
        event.key === 'Delete' &&
        event.code?.startsWith('Numpad') !== true &&
        isActivePaneNonAgentFullScreen?.() !== true))
  ) {
    // Why: a kitty-protocol TUI binds xterm's native CSI 127;3u / CSI 3;3~; legacy fallbacks would bypass them.
    if ((getKittyKeyboardFlagsActivePane?.() ?? 0) > 0) {
      return null
    }
    // Why: ⌥⌦ mirrors iTerm2's Natural Text Editing ESC d (#21491); Linux/Windows keep xterm's native CSI 3;3~.
    return { type: 'sendInput', data: event.key === 'Backspace' ? '\x1b\x7f' : '\x1bd' }
  }

  if (
    !event.metaKey &&
    !event.ctrlKey &&
    event.altKey &&
    !event.shiftKey &&
    event.code?.startsWith('Numpad') !== true &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    // Why: a kitty-protocol TUI binds alt+arrow via xterm's native CSI 1;3D/C; \eb/\ef would reach it as alt+b/f.
    if ((getKittyKeyboardFlagsActivePane?.() ?? 0) > 0) {
      return null
    }
    // Why: ConPTY turns \eb/\ef into Alt+B/F, which Codex and PSReadLine don't read as alt+←/→; Git Bash binds the native form (#29177).
    if (isLocalWindowsConptyPane?.()) {
      return null
    }
    // Why: readline doesn't bind xterm's \e[1;3D/C for alt+←/→, so translate to \eb/\ef for word-nav (iTerm2 "Esc+" behavior).
    return { type: 'sendInput', data: event.key === 'ArrowLeft' ? '\x1bb' : '\x1bf' }
  }

  if (
    !isMac &&
    !event.metaKey &&
    event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    // Why: a kitty-protocol TUI binds ctrl+arrow via xterm's native CSI 1;5D/C; \eb/\ef would reach it as alt+b/f.
    if ((getKittyKeyboardFlagsActivePane?.() ?? 0) > 0) {
      return null
    }
    // Why: local Windows ConPTY (PSReadLine) binds Ctrl+←/→ itself; sending \eb/\ef prints stray b/f. Remote/WSL run readline.
    if (isLocalWindowsConptyPane?.()) {
      return null
    }
    // Why: stock zsh and older readline don't bind xterm's \e[1;5D/C, so translate Ctrl+←/→ to \eb/\ef for word-nav; !isMac since Mac reserves Ctrl+Arrow.
    return { type: 'sendInput', data: event.key === 'ArrowLeft' ? '\x1bb' : '\x1bf' }
  }

  if (
    !isMac &&
    !event.metaKey &&
    event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === 'Delete' &&
    event.code?.startsWith('Numpad') !== true
  ) {
    if (
      // Why: Windows PTY hosts (local ConPTY or remote/SSH) run PSReadLine, which binds Ctrl+Delete itself; \ed arrives as Alt+D.
      isWindowsTerminalHost() ||
      getActivePaneCtrlDeleteEncoding?.() !== 'esc-d'
    ) {
      return null
    }
    return { type: 'sendInput', data: '\x1bd' }
  }

  const optionAction = resolveTerminalOptionShortcutAction(event, {
    isMac,
    macOptionAsAlt,
    optionKeyLocations,
    getKittyKeyboardFlags: () => getKittyKeyboardFlagsActivePane?.() ?? 0,
    layoutCharacterForCode
  })
  if (optionAction) {
    return optionAction
  }

  return null
}
