import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import { normalizeTerminalShortcutPolicy } from '../../../../shared/keybindings/effective'
import type {
  KeybindingOverrides,
  PhysicalModifierToken
} from '../../../../shared/keybindings/types'
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { dictationShortcutMode } from '../../../../shared/speech/dictation/dictation-shortcut-mode'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { getKeybindingContext } from '../terminal/workbench/terminal-workspace-model'
import {
  DICTATION_HOLD_START_EVENT,
  readDictationHoldStartModifier
} from './dictation-control-events'

type HoldDictationGestureOptions = {
  canStartDictation: () => boolean
  isDictationUnderway: () => boolean
  keybindings: KeybindingOverrides
  voice: GlobalSettings['voice'] | undefined
  terminalShortcutPolicy: GlobalSettings['terminalShortcutPolicy'] | undefined
  startDictation: () => Promise<void> | void
  stopDictation: () => Promise<void> | void
}

type HoldDictationReleaseMatcher = (event: KeyboardEvent) => boolean

type ActiveHold = {
  matchesRelease: HoldDictationReleaseMatcher
  /** True for modifier-only double-tap holds, whose release keyup is never hidden behind Cmd. */
  isModifierOnly: boolean
  pressedAt: number
  /** Latest keydown for this press, key repeat included. */
  lastDownAt: number
  startedDictation: boolean
}

// Auto: a press held this long records until release; a shorter tap leaves dictation running.
const AUTO_HOLD_THRESHOLD_MS = 300

type HeldModifiers = {
  alt: boolean
  control: boolean
  meta: boolean
  shift: boolean
}

const MODIFIER_KEYS_BY_NAME: Partial<Record<string, keyof HeldModifiers>> = {
  Alt: 'alt',
  AltGraph: 'alt',
  Control: 'control',
  Ctrl: 'control',
  Meta: 'meta',
  OS: 'meta',
  Shift: 'shift'
}

const UNRELIABLE_KEY_VALUES = new Set(['', 'Dead', 'Unidentified'])
const UNRELIABLE_CODE_VALUES = new Set(['', 'Unidentified'])

function normalizeReleasedKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key
}

function getReleasedModifier(event: KeyboardEvent): keyof HeldModifiers | null {
  const byKey = MODIFIER_KEYS_BY_NAME[event.key]
  if (byKey) {
    return byKey
  }
  if (event.code.startsWith('Alt')) {
    return 'alt'
  }
  if (event.code.startsWith('Control')) {
    return 'control'
  }
  if (event.code.startsWith('Meta')) {
    return 'meta'
  }
  if (event.code.startsWith('Shift')) {
    return 'shift'
  }
  return null
}

function getReleasedPrimaryKey(event: KeyboardEvent): string | null {
  if (getReleasedModifier(event)) {
    return null
  }
  const key = normalizeReleasedKey(event.key)
  return UNRELIABLE_KEY_VALUES.has(key) ? null : key
}

function getReleasedPrimaryCode(event: KeyboardEvent): string | null {
  if (getReleasedModifier(event) || UNRELIABLE_CODE_VALUES.has(event.code)) {
    return null
  }
  return event.code
}

const HELD_MODIFIER_BY_DOUBLE_TAP_TOKEN: Record<PhysicalModifierToken, keyof HeldModifiers> = {
  Alt: 'alt',
  Cmd: 'meta',
  Ctrl: 'control',
  Shift: 'shift'
}

function createModifierReleaseMatcher(
  modifier: PhysicalModifierToken
): HoldDictationReleaseMatcher {
  const heldModifier = HELD_MODIFIER_BY_DOUBLE_TAP_TOKEN[modifier]
  return (releaseEvent) => getReleasedModifier(releaseEvent) === heldModifier
}

function createHoldDictationReleaseMatcher(event: KeyboardEvent): HoldDictationReleaseMatcher {
  const primaryKey = getReleasedPrimaryKey(event)
  const primaryCode = getReleasedPrimaryCode(event)
  const heldModifiers: HeldModifiers = {
    alt: event.altKey,
    control: event.ctrlKey,
    meta: event.metaKey,
    shift: event.shiftKey
  }

  return (releaseEvent) => {
    const releasedModifier = getReleasedModifier(releaseEvent)
    if (releasedModifier) {
      return heldModifiers[releasedModifier]
    }
    // Modifiers may already be released at keyup; match the accepted keydown’s primary key identity.
    const releasePrimaryCode = getReleasedPrimaryCode(releaseEvent)
    if (primaryCode !== null && releasePrimaryCode !== null) {
      return releasePrimaryCode === primaryCode
    }
    return primaryKey !== null && getReleasedPrimaryKey(releaseEvent) === primaryKey
  }
}

export function useHoldDictationGesture({
  canStartDictation,
  isDictationUnderway,
  keybindings,
  voice,
  terminalShortcutPolicy,
  startDictation,
  stopDictation
}: HoldDictationGestureOptions): { isHolding: () => boolean } {
  const activeHoldRef = useRef<ActiveHold | null>(null)
  const mode = dictationShortcutMode(voice)
  const enabled = voice?.enabled === true
  // Settings and keybinding refreshes re-create these inputs; re-running the effect would end a held dictation.
  const start = useEffectEvent(() => void startDictation())
  const stop = useEffectEvent(() => void stopDictation())
  const canStart = useEffectEvent(() => canStartDictation())
  const isUnderway = useEffectEvent(() => isDictationUnderway())
  // Main forwards Hold and Auto presses, so the terminal shortcut policy it would apply is applied here.
  const matchesShortcut = useEffectEvent((e: KeyboardEvent) =>
    keybindingMatchesAction('voice.dictation', e, getShortcutPlatform(), keybindings, {
      context: getKeybindingContext(e.target),
      terminalShortcutPolicy
    })
  )
  const notifyTerminalCapture = useEffectEvent(() => {
    if (normalizeTerminalShortcutPolicy(terminalShortcutPolicy) === 'orca-first') {
      showTerminalShortcutCaptureNotification({
        actionId: 'voice.dictation',
        platform: getShortcutPlatform(),
        keybindings
      })
    }
  })

  // Hold and Auto own DOM press/release events; main before-input-event suppresses keyup after preventDefault.
  useEffect(() => {
    if (mode === 'toggle' || !enabled) {
      return
    }

    // Losing the release (blur, hidden, mode change) ends the press; chorded keys use key repeat, while modifier-only holds time elapsed duration directly.
    const endHold = (releasedAt: number | null = null): void => {
      const hold = activeHoldRef.current
      if (!hold) {
        return
      }
      activeHoldRef.current = null
      const effectiveReleasedAt =
        releasedAt ?? (hold.isModifierOnly ? performance.now() : hold.lastDownAt)
      const held = effectiveReleasedAt - hold.pressedAt >= AUTO_HOLD_THRESHOLD_MS
      if (mode === 'hold' || (hold.startedDictation && held)) {
        stop()
      }
    }

    const handleHoldStart = (modifier: PhysicalModifierToken): void => {
      const active = document.activeElement
      if (active instanceof Element && active.closest('[data-shortcut-recorder-active]')) {
        return
      }
      if (active instanceof HTMLIFrameElement && active.hasAttribute('sandbox')) {
        // Sandboxed iframes isolate keyup from the outer window; Auto falls back to toggle and Hold stays idle.
        if (mode === 'auto') {
          if (isUnderway()) {
            stop()
          } else if (canStart()) {
            start()
          }
        }
        return
      }
      if (mode === 'auto' && isUnderway()) {
        // A tap started this dictation; the next press ends it.
        activeHoldRef.current = null
        stop()
        return
      }
      const now = performance.now()
      const hold: ActiveHold = {
        matchesRelease: createModifierReleaseMatcher(modifier),
        isModifierOnly: true,
        pressedAt: now,
        lastDownAt: now,
        startedDictation: false
      }
      activeHoldRef.current = hold
      if (canStart()) {
        hold.startedDictation = true
        start()
      }
    }

    const handleKeyDown = (e: KeyboardEvent): void => {
      const activeHold = activeHoldRef.current
      if (e.repeat && activeHold?.isModifierOnly && activeHold.matchesRelease(e)) {
        activeHold.lastDownAt = performance.now()
        return
      }
      if (textInputOwnsComposition(e) || !matchesShortcut(e)) {
        return
      }
      if (e.target instanceof Element && e.target.closest('[data-shortcut-recorder-active]')) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        if (getKeybindingContext(e.target) === 'terminal') {
          notifyTerminalCapture()
        }
        if (mode === 'auto' && isUnderway()) {
          // A tap started this dictation; the next press ends it.
          activeHoldRef.current = null
          stop()
          return
        }
        const now = performance.now()
        activeHoldRef.current = {
          matchesRelease: createHoldDictationReleaseMatcher(e),
          isModifierOnly: false,
          pressedAt: now,
          lastDownAt: now,
          startedDictation: false
        }
      }
      const hold = activeHoldRef.current
      if (hold) {
        hold.lastDownAt = performance.now()
      }
      // One dictation per press: key repeat after an automatic stop must not start another.
      if (hold && !hold.startedDictation && canStart()) {
        hold.startedDictation = true
        start()
      }
    }

    const handleKeyUp = (e: KeyboardEvent): void => {
      const hold = activeHoldRef.current
      if (hold && (hold.matchesRelease(e) || (!hold.isModifierOnly && matchesShortcut(e)))) {
        // macOS drops a chorded key's keyup while Cmd is held, so only modifier-only holds time Meta keyup directly.
        const cmdHidesKeyUp =
          !hold.isModifierOnly &&
          getShortcutPlatform() === 'darwin' &&
          (e.metaKey || getReleasedModifier(e) === 'meta')
        endHold(cmdHidesKeyUp ? null : performance.now())
      }
    }

    const handleDocumentHoldStart = (event: Event): void => {
      const modifier = readDictationHoldStartModifier(event)
      if (modifier) {
        handleHoldStart(modifier)
      }
    }

    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') {
        endHold()
      }
    }
    const handleBlur = (): void => endHold()

    const unsubscribeHoldStart = window.api?.ui?.onDictationHoldStart?.((data) =>
      handleHoldStart(data.modifier)
    )
    document.addEventListener(DICTATION_HOLD_START_EVENT, handleDocumentHoldStart)
    addAppKeyListener('keydown', handleKeyDown)
    addAppKeyListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleBlur)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      endHold()
      unsubscribeHoldStart?.()
      document.removeEventListener(DICTATION_HOLD_START_EVENT, handleDocumentHoldStart)
      removeAppKeyListener('keydown', handleKeyDown)
      removeAppKeyListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleBlur)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [mode, enabled])

  // True while a held shortcut press is the one recording.
  const isHolding = useCallback(() => activeHoldRef.current?.startedDictation === true, [])
  return { isHolding }
}
