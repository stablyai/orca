import { normalizeTerminalShortcutPolicy } from '../../../../../shared/keybindings/effective'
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
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '../../../../../shared/keybindings/types'
import {
  decideResolvedWindowShortcutDispatch,
  type WindowShortcutVoiceSettings
} from '../../../../../shared/keybindings/window-shortcut-dispatch'
import type { WindowShortcutAction } from '../../../../../shared/keybindings/window-shortcut-policy'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { SETTINGS_STORAGE_KEY } from '../web-storage'
import { readHostVoiceEnabled } from './web-host-voice-state'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'
import type { WebUiShortcutEmitter } from './web-ui-shortcut-emitter'

export type WebUiFocusMirrorState = {
  markdownEditorFocused: boolean
  terminalInputFocused: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  shortcutRecorderFocused: boolean
}

export type WebShortcutSettingsSnapshot = {
  terminalShortcutPolicy: TerminalShortcutPolicy
  voice: WindowShortcutVoiceSettings | undefined
  voiceOwner: string | null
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

export function effectiveWebVoiceSettings(
  voice: WindowShortcutVoiceSettings | undefined
): WindowShortcutVoiceSettings | undefined {
  if (!voice) {
    return undefined
  }
  // Browsers expose no microphone on plain-http pages, so effective dictation stays disabled there.
  const canCapture = Boolean(globalThis.navigator?.mediaDevices?.getUserMedia)
  return voice.enabled && !canCapture ? { ...voice, enabled: false } : voice
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Pure read-only settings snapshot for shortcuts; never triggers load-time migration writes. */
export function readStoredWebShortcutSettings(): WebShortcutSettingsSnapshot {
  const activeOwner = zcodePlanSiteOwner(requireActiveEnvironmentOrNull())
  const hostVoiceEnabled = activeOwner ? readHostVoiceEnabled(activeOwner) : undefined
  const fallbackVoice =
    hostVoiceEnabled !== undefined
      ? effectiveWebVoiceSettings({ enabled: hostVoiceEnabled })
      : undefined
  const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
  if (!raw) {
    return { terminalShortcutPolicy: 'orca-first', voice: fallbackVoice, voiceOwner: activeOwner }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return { terminalShortcutPolicy: 'orca-first', voice: fallbackVoice, voiceOwner: activeOwner }
    }
    const rawPolicy = parsed.terminalShortcutPolicy
    const terminalShortcutPolicy = normalizeTerminalShortcutPolicy(
      rawPolicy === 'terminal-first' || rawPolicy === 'orca-first' ? rawPolicy : undefined
    )
    const rawVoice = isRecord(parsed.voice) ? parsed.voice : null
    // When paired, dictation enablement comes exclusively from the current pairing's host state.
    const enabled =
      activeOwner !== null
        ? hostVoiceEnabled === true && rawVoice?.enabled !== false
        : typeof rawVoice?.enabled === 'boolean'
          ? rawVoice.enabled
          : undefined
    const voice =
      enabled !== undefined
        ? effectiveWebVoiceSettings({
            enabled,
            dictationMode: rawVoice?.dictationMode === 'hold' ? 'hold' : 'toggle',
            ...(typeof rawVoice?.dictationHoldToRecord === 'boolean'
              ? { dictationHoldToRecord: rawVoice.dictationHoldToRecord }
              : {})
          })
        : undefined
    return { terminalShortcutPolicy, voice, voiceOwner: activeOwner }
  } catch {
    return { terminalShortcutPolicy: 'orca-first', voice: fallbackVoice, voiceOwner: activeOwner }
  }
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
  voiceSettings: WindowShortcutVoiceSettings | undefined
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

  const decision = decideResolvedWindowShortcutDispatch({
    action,
    focus,
    voiceSettings,
    isAutoRepeat,
    focusedShortcutContext,
    input,
    platform,
    keybindings
  })
  if (decision.kind === 'pass') {
    return false
  }

  consumeEvent(event)
  if (decision.kind === 'consume-only') {
    return true
  }

  if (decision.capturedTerminalActionId) {
    emitter.emitTerminalShortcutCaptured(decision.capturedTerminalActionId)
  }
  emitter.emitAction(decision.action, { preferBrowserAddressBar: decision.preferBrowserAddressBar })
  return true
}
