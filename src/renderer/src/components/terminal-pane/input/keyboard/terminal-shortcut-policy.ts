import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type {
  KeybindingInput,
  KeybindingActionId,
  KeybindingMatchOptions,
  KeybindingOverrides
} from '#shared/keybindings/types'
import {
  encodeModifyOtherKeysEnter,
  encodeTerminalCtrlEnter,
  encodeTerminalShiftEnter,
  TERMINAL_CSI_U_CTRL_M_INPUT,
  TERMINAL_CTRL_BACKSPACE_INPUT,
  TERMINAL_WINDOWS_CMD_CTRL_BACKSPACE_INPUT
} from '#shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'
import { encodeCommandArrow } from './terminal-command-arrow'
import { resolveTerminalOptionShortcutAction } from './terminal-option-shortcut-policy'
import type { TerminalShortcutContext } from './terminal-shortcut-context'
import type { TerminalOptionKittyRelease } from './terminal-option-kitty-release'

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

// The two closeActivePane bindings below, for surfaces that close the active pane under their own priority policy.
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
  | { type: 'focusPane'; direction: 'next' | 'previous'; allTypes?: boolean }
  | { type: 'equalizePaneSizes' }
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

type ActionBinding = readonly [KeybindingActionId, TerminalShortcutAction]

// Retain copy/select-all ownership through repeat and keyup so Kitty cannot leak their lifecycle into the PTY.
const HELD_ACTION_BINDINGS: readonly ActionBinding[] = [
  // Why: capture this chord even on repeat without blocking the OS default input-source switch.
  ['terminal.switchInputSource', { type: 'switchInputSource' }],
  ['terminal.selectAll', { type: 'selectAll' }],
  ['terminal.copySelection', { type: 'copySelection' }],
  ['terminal.copySessionId', { type: 'copySessionId' }]
]

const FOCUS_PANE_BINDINGS: readonly ActionBinding[] = [
  ['tab.focusPreviousPane', { type: 'focusPane', direction: 'previous', allTypes: true }],
  ['tab.focusNextPane', { type: 'focusPane', direction: 'next', allTypes: true }],
  ['terminal.focusPreviousPane', { type: 'focusPane', direction: 'previous' }],
  ['terminal.focusNextPane', { type: 'focusPane', direction: 'next' }]
]

// In precedence order: the first match wins.
const FIRST_PRESS_ACTION_BINDINGS: readonly ActionBinding[] = [
  ['terminal.search', { type: 'toggleSearch' }],
  ['terminal.clear', { type: 'clearActivePane' }],
  ...FOCUS_PANE_BINDINGS,
  ['terminal.equalizePaneSizes', { type: 'equalizePaneSizes' }],
  ['terminal.expandPane', { type: 'toggleExpandActivePane' }],
  ['terminal.setTitle', { type: 'setTitle' }],
  ['terminal.clearPaneTitle', { type: 'clearPaneTitle' }],
  // Treat remapped terminal-scope tab.close as pane close; floating L2 defers so splits never close the whole tab.
  ['terminal.closePane', { type: 'closeActivePane' }],
  ['tab.close', { type: 'closeActivePane' }],
  ['terminal.splitRight', { type: 'splitActivePane', direction: 'vertical' }],
  ['terminal.splitDown', { type: 'splitActivePane', direction: 'horizontal' }]
]

/** Resolve platform-aware Orca shortcuts and byte fallbacks before xterm encoding. */
export function resolveTerminalShortcutAction(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): TerminalShortcutAction | null {
  const boundAction =
    matchBoundAction(HELD_ACTION_BINDINGS, event, context) ??
    matchBoundAction(
      event.repeat ? FOCUS_PANE_BINDINGS : FIRST_PRESS_ACTION_BINDINGS,
      event,
      context
    )
  if (boundAction) {
    return boundAction
  }

  const editingAction = resolveEditingKey(event, context)
  if (editingAction !== undefined) {
    return editingAction
  }

  return resolveTerminalOptionShortcutAction(event, {
    isMac: context.isMac,
    macOptionAsAlt: context.macOptionAsAlt ?? 'false',
    optionKeyLocations: context.optionKeyLocations ?? 0,
    getKittyKeyboardFlags: () => kittyFlags(context),
    layoutCharacterForCode: context.layoutCharacterForCode
  })
}

function matchBoundAction(
  bindings: readonly ActionBinding[],
  event: TerminalShortcutEvent,
  { isMac, isWindows, keybindings, terminalShortcutPolicy = 'orca-first' }: TerminalShortcutContext
): TerminalShortcutAction | null {
  const platform: NodeJS.Platform = isMac ? 'darwin' : isWindows ? 'win32' : 'linux'
  const options: KeybindingMatchOptions = { context: 'terminal', terminalShortcutPolicy }
  const bound = bindings.find(([actionId]) =>
    keybindingMatchesAction(actionId, event, platform, keybindings, options)
  )
  return bound ? bound[1] : null
}

/** `null` leaves the key to xterm's own encoding; `undefined` lets the Option policy decide. */
type EditingKeyResolution = TerminalShortcutAction | null | undefined

function resolveEditingKey(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): EditingKeyResolution {
  switch (soleModifier(event)) {
    case 'shift':
      return event.key === 'Enter' ? resolveShiftEnter(context) : undefined
    case 'alt':
      return resolveAltEditingKey(event, context)
    case 'ctrl':
      return resolveCtrlEditingKey(event, context)
    case 'meta':
      return context.isMac ? resolveCmdEditingKey(event, context) : undefined
    case null:
      return undefined
  }
}

const MODIFIERS = ['shift', 'alt', 'ctrl', 'meta'] as const

function soleModifier(event: TerminalShortcutEvent): (typeof MODIFIERS)[number] | null {
  const held = MODIFIERS.filter((modifier) => event[`${modifier}Key`])
  return held.length === 1 ? held[0] : null
}

function resolveShiftEnter(context: TerminalShortcutContext): TerminalShortcutAction {
  // Why: negotiated KKP is authoritative everywhere; trusted pane evidence also preserves Droid's Windows encoding without KKP.
  const hasTrustedWindowsCsiU =
    isWindowsTerminalHost(context) && context.getWindowsShiftEnterEncoding?.() === 'csi-u'
  return sendInput(
    encodeTerminalShiftEnter({
      // Why: CSI-u is application input, not universal; without trusted Windows evidence, require active KKP negotiation.
      canSendCsiU: hasTrustedWindowsCsiU || kittyFlags(context) > 0,
      modifyOtherKeys: context.getModifyOtherKeysActivePane?.() ?? 0
    })
  )
}

function resolveAltEditingKey(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): EditingKeyResolution {
  if (event.key === 'Enter' && kittyFlags(context) === 0) {
    // Why: without modifyOtherKeys, xterm's own `ESC CR` stays the Alt+Enter encoding.
    const data = encodeModifyOtherKeysEnter(context.getModifyOtherKeysActivePane?.() ?? 0, 3)
    return data ? sendInput(data) : undefined
  }
  if (event.key === 'Backspace' || isMacOptionForwardDelete(event, context)) {
    // Why: a kitty-protocol TUI binds xterm's native CSI 127;3u / CSI 3;3~; legacy fallbacks would bypass them.
    if (kittyFlags(context) > 0) {
      return null
    }
    // Why: ⌥⌦ mirrors iTerm2's Natural Text Editing ESC d (#21491); Linux/Windows keep xterm's native CSI 3;3~.
    return sendInput(event.key === 'Backspace' ? '\x1b\x7f' : '\x1bd')
  }
  if (isHorizontalArrow(event) && !isNumpadKey(event)) {
    return resolveWordArrow(event, context)
  }
  return undefined
}

function isMacOptionForwardDelete(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): boolean {
  return (
    context.isMac &&
    event.key === 'Delete' &&
    !isNumpadKey(event) &&
    context.isActivePaneNonAgentFullScreen?.() !== true
  )
}

function resolveCtrlEditingKey(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): EditingKeyResolution {
  if (event.key === 'Enter') {
    // Why: preserve query-only TUI chords elsewhere; local ConPTY shells require negotiation or trusted consumer evidence (#12329).
    const canSendCsiU =
      context.isLocalWindowsConptyPane?.() !== true ||
      kittyFlags(context) > 0 ||
      context.hasCtrlEnterCsiUAuthority?.() === true
    return sendInput(encodeTerminalCtrlEnter(canSendCsiU))
  }
  if (event.key === 'Backspace') {
    return sendInput(
      context.isWindowsCmdPromptPane?.() && kittyFlags(context) === 0
        ? TERMINAL_WINDOWS_CMD_CTRL_BACKSPACE_INPUT
        : TERMINAL_CTRL_BACKSPACE_INPUT
    )
  }
  if (
    (event.key === 'm' || event.key === 'M') &&
    kittyFlags(context) === 0 &&
    context.hasCtrlMCsiUAuthority?.() === true
  ) {
    // Why: Grok skips Kitty negotiation under xterm.js 6.0 and decodes CSI-u Ctrl+M to toggle multiline (#9736).
    return sendInput(TERMINAL_CSI_U_CTRL_M_INPUT)
  }
  // Mac reserves Ctrl+Arrow and binds no Ctrl+Delete.
  if (context.isMac) {
    return undefined
  }
  if (isHorizontalArrow(event)) {
    return resolveWordArrow(event, context)
  }
  if (event.key === 'Delete' && !isNumpadKey(event)) {
    // Why: Windows PTY hosts (local ConPTY or remote/SSH) run PSReadLine, which binds Ctrl+Delete itself; \ed arrives as Alt+D.
    return isWindowsTerminalHost(context) || context.getActivePaneCtrlDeleteEncoding?.() !== 'esc-d'
      ? null
      : sendInput('\x1bd')
  }
  return undefined
}

/** Alt+←/→ and Ctrl+←/→ as word navigation. */
function resolveWordArrow(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): TerminalShortcutAction | null {
  // Why: a kitty-protocol TUI binds these via xterm's native CSI 1;3D/C and 1;5D/C; \eb/\ef would reach it as alt+b/f.
  if (kittyFlags(context) > 0) {
    return null
  }
  // Why: ConPTY turns \eb/\ef into Alt+B/F, which Codex and PSReadLine don't read as word arrows; Git Bash binds the native form (#29177). Remote/WSL run readline.
  if (context.isLocalWindowsConptyPane?.()) {
    return null
  }
  // Why: readline and stock zsh don't bind xterm's native forms, so translate to \eb/\ef (iTerm2 "Esc+" behavior).
  return sendInput(event.key === 'ArrowLeft' ? '\x1bb' : '\x1bf')
}

function resolveCmdEditingKey(
  event: TerminalShortcutEvent,
  context: TerminalShortcutContext
): EditingKeyResolution {
  switch (event.key) {
    case 'Backspace':
      return sendInput('\x15')
    case 'Delete':
      return sendInput('\x0b')
    case 'ArrowLeft':
    case 'ArrowRight':
      return sendInput(
        encodeCommandArrow(
          event.key,
          kittyFlags(context),
          context.getActivePaneKittyCmdArrowEncoding
        )
      )
    // Why: macOS users expect Cmd+↑/↓ and Cmd+Home/End to scroll scrollback, not write escape bytes to the shell.
    case 'ArrowUp':
    case 'Home':
      return { type: 'scrollViewport', position: 'top' }
    case 'ArrowDown':
    case 'End':
      return { type: 'scrollViewport', position: 'bottom' }
    default:
      return undefined
  }
}

function sendInput(data: string): TerminalShortcutAction {
  return { type: 'sendInput', data }
}

function kittyFlags(context: TerminalShortcutContext): number {
  return context.getKittyKeyboardFlagsActivePane?.() ?? 0
}

function isWindowsTerminalHost(context: TerminalShortcutContext): boolean {
  return context.isWindowsTerminalHost?.() ?? context.isWindows ?? false
}

function isHorizontalArrow(event: TerminalShortcutEvent): boolean {
  return event.key === 'ArrowLeft' || event.key === 'ArrowRight'
}

function isNumpadKey(event: TerminalShortcutEvent): boolean {
  return event.code?.startsWith('Numpad') === true
}
