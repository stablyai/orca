import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import {
  ModifierDoubleTapDetector,
  modifierFromKeyEvent,
  toModifierDoubleTapEvent,
  type DetectedDoubleTap
} from '../../../../shared/keybindings/modifier-double-tap-detector'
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

type HoldDictationGestureOptions = {
  canStartDictation: () => boolean
  isDictationUnderway: () => boolean
  cancelPendingStart?: () => boolean
  keybindings: KeybindingOverrides
  voice: GlobalSettings['voice'] | undefined
  terminalShortcutPolicy: GlobalSettings['terminalShortcutPolicy'] | undefined
  startDictation: () => Promise<void> | void
  stopDictation: () => Promise<void> | void
}

type HoldDictationReleaseMatcher = (event: KeyboardEvent) => boolean

type ActiveHold = {
  matchesRelease: HoldDictationReleaseMatcher
  pressedAt: number
  /** Latest keydown for this press, key repeat included. */
  lastDownAt: number
  startedDictation: boolean
  isDoubleTap: boolean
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

function createDoubleTapReleaseMatcher(
  modifier: PhysicalModifierToken
): HoldDictationReleaseMatcher {
  return (releaseEvent) => modifierFromKeyEvent(releaseEvent.code, releaseEvent.key) === modifier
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
  cancelPendingStart,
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
  const cancelPending = useEffectEvent(() => cancelPendingStart?.() === true)
  // Main forwards Hold and Auto presses, so the terminal shortcut policy it would apply is applied here.
  const matchesShortcut = useEffectEvent(
    (e: KeyboardEvent, doubleTapModifier?: PhysicalModifierToken) =>
      keybindingMatchesAction(
        'voice.dictation',
        doubleTapModifier ? { doubleTapModifier } : e,
        getShortcutPlatform(),
        keybindings,
        {
          // Bare modifiers emit no terminal bytes, so double-tap shortcuts stay active in terminal-first mode.
          context: doubleTapModifier ? 'app' : getKeybindingContext(e.target),
          terminalShortcutPolicy
        }
      )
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

    const doubleTapDetector = new ModifierDoubleTapDetector()

    const isShortcutRecorderEvent = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('[data-shortcut-recorder-active]') !== null

    const processDoubleTap = (
      e: KeyboardEvent,
      type: 'keyDown' | 'keyUp'
    ): DetectedDoubleTap | null => {
      if (textInputOwnsComposition(e)) {
        doubleTapDetector.reset()
        return null
      }
      return doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type,
          code: e.code,
          key: e.key,
          shift: e.shiftKey,
          control: e.ctrlKey,
          alt: e.altKey,
          meta: e.metaKey,
          isAutoRepeat: e.repeat
        }),
        performance.now()
      )
    }

    // Losing the release ends the press; without a release time, key repeat times chords and elapsed time times double-taps.
    const endHold = (releasedAt: number | null = null): void => {
      const hold = activeHoldRef.current
      if (!hold) {
        return
      }
      activeHoldRef.current = null
      const endAt = releasedAt ?? (hold.isDoubleTap ? performance.now() : hold.lastDownAt)
      const held = endAt - hold.pressedAt >= AUTO_HOLD_THRESHOLD_MS
      if (mode === 'hold' || (hold.startedDictation && held)) {
        stop()
      }
    }

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isShortcutRecorderEvent(e.target)) {
        doubleTapDetector.reset()
        return
      }
      const detectedDoubleTap = processDoubleTap(e, 'keyDown')
      if (textInputOwnsComposition(e)) {
        return
      }
      const activeDoubleTapRepeat =
        e.repeat &&
        activeHoldRef.current?.isDoubleTap === true &&
        activeHoldRef.current.matchesRelease(e)
      const matchedDoubleTap =
        detectedDoubleTap !== null && matchesShortcut(e, detectedDoubleTap.modifier)
      const matchedChord = !matchedDoubleTap && matchesShortcut(e)
      if (!activeDoubleTapRepeat && !matchedDoubleTap && !matchedChord) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        if (getKeybindingContext(e.target) === 'terminal') {
          notifyTerminalCapture()
        }
        if (mode === 'auto' && cancelPending()) {
          // A second press while the model check runs takes the first one back.
          activeHoldRef.current = null
          return
        }
        if (mode === 'auto' && isUnderway()) {
          // A tap started this dictation; the next press ends it.
          activeHoldRef.current = null
          stop()
          return
        }
        const now = performance.now()
        activeHoldRef.current = {
          matchesRelease: matchedDoubleTap
            ? createDoubleTapReleaseMatcher(detectedDoubleTap.modifier)
            : createHoldDictationReleaseMatcher(e),
          pressedAt: now,
          lastDownAt: now,
          startedDictation: false,
          isDoubleTap: matchedDoubleTap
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
      if (isShortcutRecorderEvent(e.target)) {
        doubleTapDetector.reset()
      } else {
        processDoubleTap(e, 'keyUp')
      }
      const hold = activeHoldRef.current
      if (hold && (hold.matchesRelease(e) || (!hold.isDoubleTap && matchesShortcut(e)))) {
        // macOS drops the primary key's keyup while Cmd is held, but bare Cmd still emits keyup.
        const cmdHidesKeyUp =
          !hold.isDoubleTap &&
          getShortcutPlatform() === 'darwin' &&
          (e.metaKey || getReleasedModifier(e) === 'meta')
        endHold(cmdHidesKeyUp ? null : performance.now())
      }
    }

    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') {
        doubleTapDetector.reset()
        endHold()
      }
    }
    const handleBlur = (): void => {
      doubleTapDetector.reset()
      endHold()
    }

    addAppKeyListener('keydown', handleKeyDown)
    addAppKeyListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleBlur)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      doubleTapDetector.reset()
      endHold()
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
