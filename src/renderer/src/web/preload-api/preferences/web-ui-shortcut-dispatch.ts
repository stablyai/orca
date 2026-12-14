import { keyTokenFromInput } from '../../../../../shared/keybindings/input-key-identities'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import {
  toModifierDoubleTapEvent,
  type ModifierDoubleTapEvent
} from '../../../../../shared/keybindings/modifier-double-tap-detector'
import { isDoubleTapBinding } from '../../../../../shared/keybindings/normalization'
import {
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../../../shared/keybindings/text-input-shortcut-policy'
import type {
  KeybindingMatchOptions,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import {
  getWindowShortcutActionId,
  windowShortcutActionCapturesTerminal,
  type WindowShortcutAction
} from '../../../../../shared/keybindings/window-shortcut-policy'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { dictationShortcutMode } from '../../../../../shared/speech/dictation/dictation-shortcut-mode'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { WebUiShortcutEmitter } from './web-ui-shortcut-emitter'

export type WebUiFocusMirrorState = {
  markdownEditorFocused: boolean
  terminalInputFocused: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  shortcutRecorderFocused: boolean
}

export function elementMatchesClosest(target: unknown, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null
}

export function isXtermHelperTextareaTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.classList.contains('xterm-helper-textarea')
}

export function isComposingShortcutEvent(event: KeyboardEvent): boolean {
  return isImeOwnedKeyboardEvent(event) || event.key === 'Process'
}

export function isDoubleTapBlockedByComposition(event: KeyboardEvent): boolean {
  return isComposingShortcutEvent(event) || textInputOwnsComposition(event)
}

export function hasDoubleTapOverride(overrides: KeybindingOverrides): boolean {
  for (const bindings of Object.values(overrides)) {
    if (bindings?.some(isDoubleTapBinding)) {
      return true
    }
  }
  return false
}

export function toWebDoubleTapEvent(
  event: KeyboardEvent,
  type: 'keyDown' | 'keyUp'
): ModifierDoubleTapEvent {
  return toModifierDoubleTapEvent({
    type,
    code: event.code,
    key: event.key,
    shift: event.shiftKey,
    control: event.ctrlKey,
    alt: event.altKey,
    meta: event.metaKey,
    isAutoRepeat: type === 'keyDown' ? event.repeat : false
  })
}

// TipTap owns bare Cmd/Ctrl+B and Cmd/Ctrl+K; preserve modifier variants.
export function isMarkdownEditorReservedChord(
  event: KeyboardEvent,
  platform: NodeJS.Platform
): boolean {
  const primaryModifier = platform === 'darwin' ? event.metaKey : event.ctrlKey
  const secondaryModifier = platform === 'darwin' ? event.ctrlKey : event.metaKey
  return (
    primaryModifier &&
    !secondaryModifier &&
    !event.altKey &&
    !event.shiftKey &&
    (event.code === 'KeyB' || keyTokenFromInput(event, platform) === 'K')
  )
}

function consumeEvent(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopImmediatePropagation()
}

export function dispatchResolvedWebShortcutAction(args: {
  event: KeyboardEvent
  action: WindowShortcutAction
  emitter: WebUiShortcutEmitter
  focus: WebUiFocusMirrorState
  voiceSettings: GlobalSettings['voice'] | undefined
  isAutoRepeat: boolean
  focusedShortcutContext: KeybindingMatchOptions
  input: TextShortcutInput
  platform: NodeJS.Platform
  keybindings: KeybindingOverrides
}): boolean {
  const {
    event,
    action,
    emitter,
    focus,
    voiceSettings,
    isAutoRepeat,
    focusedShortcutContext,
    input,
    platform,
    keybindings
  } = args

  if (!emitter.hasHandler(action)) {
    return false
  }
  if (
    focus.floatingTerminalInputFocused &&
    (action.type === 'toggleLeftSidebar' || action.type === 'toggleRightSidebar')
  ) {
    return false
  }

  const isIndexJump = action.type === 'jumpToWorktreeIndex' || action.type === 'jumpToTabIndex'
  if (focus.floatingPanelFocused && isIndexJump) {
    return false
  }
  if (isIndexJump && isAutoRepeat) {
    consumeEvent(event)
    return true
  }

  const capturedTerminalActionId =
    focusedShortcutContext.context === 'terminal' &&
    focusedShortcutContext.terminalShortcutPolicy === 'orca-first' &&
    windowShortcutActionCapturesTerminal(action)
      ? getWindowShortcutActionId(action)
      : null

  // Hold and Auto need renderer keyup; consume only single-keydown toggles here.
  if (action.type === 'dictationKeyDown') {
    if (!voiceSettings?.enabled || textInputOwnsComposition(input)) {
      return false
    }
    const dictationMode = dictationShortcutMode(voiceSettings)
    const toggles =
      dictationMode === 'toggle' ||
      (dictationMode === 'auto' && input.doubleTapModifier !== undefined)
    if (!toggles) {
      return false
    }
    if (isAutoRepeat) {
      consumeEvent(event)
      return true
    }
    consumeEvent(event)
    if (capturedTerminalActionId) {
      emitter.emitTerminalShortcutCaptured(capturedTerminalActionId)
    }
    emitter.emitAction(action, { preferBrowserAddressBar: false })
    return true
  }

  if (
    (action.type === 'toggleQuickCommandsMenu' || action.type === 'toggleQuickOpen') &&
    isAutoRepeat
  ) {
    consumeEvent(event)
    return true
  }

  consumeEvent(event)
  if (capturedTerminalActionId) {
    emitter.emitTerminalShortcutCaptured(capturedTerminalActionId)
  }

  const preferBrowserAddressBar =
    action.type === 'toggleRightSidebar' &&
    focusedShortcutContext.context !== 'terminal' &&
    keybindingMatchesAction('browser.focusAddressBar', input, platform, keybindings)
  emitter.emitAction(action, { preferBrowserAddressBar })
  return true
}
