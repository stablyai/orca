import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { DICTATION_MODIFIER_PRESS, dispatchDictationControl } from './dictation-control-events'
import {
  modifierFromKeyEvent,
  modifierReleaseMatcher
} from '../../../../shared/keybindings/modifier-double-tap-detector'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import { normalizeTerminalShortcutPolicy } from '../../../../shared/keybindings/effective'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { dictationShortcutMode } from '../../../../shared/speech/dictation/dictation-shortcut-mode'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { getKeybindingContext } from '../terminal/workbench/terminal-workspace-model'

type HoldDictationGestureOptions = {
  getStartRequest: () => number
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
  matchesRelease: HoldDictationReleaseMatcher | null
  modifierOnly: boolean
  pressedAt: number
  /** Latest keydown for this press, key repeat included. */
  lastDownAt: number
  startRequest: number | null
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
  getStartRequest,
  canStartDictation,
  isDictationUnderway,
  keybindings,
  voice,
  terminalShortcutPolicy,
  startDictation,
  stopDictation
}: HoldDictationGestureOptions): { isHolding: () => boolean } {
  const activeHoldRef = useRef<ActiveHold | null>(null)
  // A button can start another recording before this shortcut is released.
  const isHolding = useCallback(
    () => activeHoldRef.current?.startRequest === getStartRequest(),
    [getStartRequest]
  )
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

  useEffect(() => {
    if (mode === 'toggle' || !enabled) {
      return
    }

    // Only an observed release confirms a modifier tap. A blurred window may never get keyup.
    const endHold = (releasedAt: number | null = null): void => {
      const hold = activeHoldRef.current
      if (!hold) {
        return
      }
      const ownsRecording = isHolding()
      activeHoldRef.current = null
      const held =
        (hold.modifierOnly && releasedAt === null) ||
        (releasedAt ?? hold.lastDownAt) - hold.pressedAt >= AUTO_HOLD_THRESHOLD_MS
      if (ownsRecording && (mode === 'hold' || held)) {
        stop()
      }
    }

    const startIfReady = (): void => {
      const hold = activeHoldRef.current
      if (!hold) {
        return
      }
      hold.lastDownAt = performance.now()
      if (hold.startRequest === null && canStart()) {
        start()
        hold.startRequest = getStartRequest()
      }
    }

    const beginHold = (
      matchesRelease: HoldDictationReleaseMatcher | null,
      modifierOnly: boolean,
      pressedAt = performance.now()
    ): void => {
      if (isUnderway()) {
        if (mode === 'auto') {
          activeHoldRef.current = null
          stop()
        }
        return
      }
      activeHoldRef.current = {
        matchesRelease,
        modifierOnly,
        pressedAt,
        lastDownAt: pressedAt,
        startRequest: null
      }
      startIfReady()
    }

    // A busy renderer can receive both edges together. Time each press where it was observed.
    const unsubscribe = window.api.ui.onDictationHold((event) => {
      if (event.type !== 'press') {
        const hold = activeHoldRef.current
        if (hold?.matchesRelease === null) {
          endHold(event.type === 'release' ? hold.pressedAt + event.heldMs : null)
        }
        return
      }
      const active = document.activeElement
      if (active?.closest('[data-shortcut-recorder-active]')) {
        return
      }
      if (active instanceof HTMLIFrameElement && active.hasAttribute('sandbox')) {
        if (mode === 'auto') {
          dispatchDictationControl('toggle')
        }
        return
      }
      beginHold(null, true)
    })
    const handleModifierPress = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail instanceof KeyboardEvent) {
        const { code, key } = event.detail
        const modifier = modifierFromKeyEvent(code, key)
        if (modifier) {
          beginHold(modifierReleaseMatcher(modifier, code), true, event.detail.timeStamp)
        }
      }
    }

    const handleKeyDown = (e: KeyboardEvent): void => {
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
        beginHold(createHoldDictationReleaseMatcher(e), false)
      } else {
        startIfReady()
      }
    }

    const handleKeyUp = (e: KeyboardEvent): void => {
      const hold = activeHoldRef.current
      if (hold && (hold.matchesRelease?.(e) || (!hold.modifierOnly && matchesShortcut(e)))) {
        if (hold.modifierOnly) {
          endHold(e.timeStamp)
          return
        }
        // macOS drops the key's keyup while Cmd is held, so no keyup under Cmd times the key.
        const cmdHidesKeyUp =
          getShortcutPlatform() === 'darwin' && (e.metaKey || getReleasedModifier(e) === 'meta')
        endHold(cmdHidesKeyUp ? null : performance.now())
      }
    }

    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') {
        endHold()
      }
    }
    const handleBlur = (): void => endHold()

    document.addEventListener(DICTATION_MODIFIER_PRESS, handleModifierPress)
    addAppKeyListener('keydown', handleKeyDown)
    addAppKeyListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleBlur)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      endHold()
      unsubscribe()
      document.removeEventListener(DICTATION_MODIFIER_PRESS, handleModifierPress)
      removeAppKeyListener('keydown', handleKeyDown)
      removeAppKeyListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleBlur)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [mode, enabled, getStartRequest, isHolding])

  return { isHolding }
}
