import {
  useMemo,
  type CompositionEvent as ReactCompositionEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'

type ImeKeyboardEvent = {
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
}

/** True when the IME, rather than Orca, owns a keyboard event. Generic so synthetic, native, and
 * gesture events each pass their own richer shape. */
export function isImeOwnedKeyboardEvent<KeyEvent extends ImeKeyboardEvent>(
  event: KeyEvent
): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.isComposing === true ||
    event.nativeEvent?.keyCode === 229
  )
}

/** True when `code` is the physical Enter key or unknown, as IMEs report for processed keys. */
export function isEnterOrUnknownCode(code: string | undefined): boolean {
  return !code || code === 'Unidentified' || code === 'Enter' || code === 'NumpadEnter'
}

type ImeEnterGestureEvent = Pick<ReactKeyboardEvent, 'key' | 'keyCode'> & {
  altKey?: boolean
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
  preventDefault?: () => void
  repeat?: boolean
  shiftKey?: boolean
  timeStamp?: number
}

type ImeCompositionEndEvent = Pick<ReactCompositionEvent, 'data' | 'target' | 'timeStamp'> & {
  currentTarget?: EventTarget | null
}

type PendingChordEnter = {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  timeStamp: number
}

// Hangul has no candidate step; macOS Chromium commits on Cmd+Enter without redispatching the keydown.
const HANGUL_ONLY = /^\p{Script=Hangul}+$/u
const CHORD_COMMIT_WINDOW_MS = 100
const REDISPATCH_ABSORB_WINDOW_MS = 32
const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift'])

function isExplicitEnterKey(event: Pick<ImeEnterGestureEvent, 'key' | 'code'>): boolean {
  return (
    event.key === 'Enter' ||
    (event.key === 'Process' && (event.code === 'Enter' || event.code === 'NumpadEnter'))
  )
}

function sameChordModifiers(
  event: Pick<ImeEnterGestureEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
  chord: PendingChordEnter
): boolean {
  return (
    Boolean(event.altKey) === chord.altKey &&
    Boolean(event.ctrlKey) === chord.ctrlKey &&
    Boolean(event.metaKey) === chord.metaKey &&
    Boolean(event.shiftKey) === chord.shiftKey
  )
}

function withinWindow(later: number, earlier: number, limitMs: number): boolean {
  const delta = later - earlier
  return delta >= 0 && delta <= limitMs
}

export type ImeEnterGestureOwnership = {
  isComposing: () => boolean
  ownsKeyDown: (event: ImeEnterGestureEvent) => boolean
  onCompositionEnd: (
    event: ImeCompositionEndEvent
  ) => ((beforeReplay?: () => void) => void) | undefined
  reset: () => void
  setComposing: (active: boolean) => void
}

/** Enter belongs to the IME only while it composes. The bare Enter that can follow compositionend
 * from the same keypress (Hangul, Vietnamese) is the user's own Enter; candidate IMEs send none.
 * Mod+Enter during Hangul commits without redispatching on macOS, so replay it once after commit. */
export function createImeEnterGestureOwnership(): ImeEnterGestureOwnership {
  let composing = false
  let pendingChord: PendingChordEnter | null = null
  let handledChord: PendingChordEnter | null = null
  let dispatching = false
  let generation = 0

  const invalidate = (): void => {
    generation += 1
    pendingChord = null
    handledChord = null
  }

  return {
    isComposing: () => composing,
    ownsKeyDown: (event: ImeEnterGestureEvent): boolean => {
      if (dispatching) {
        return false
      }
      const enter =
        event.key === 'Enter' || (event.key === 'Process' && isEnterOrUnknownCode(event.code))
      const now = event.timeStamp ?? 0
      if (handledChord) {
        const chord = handledChord
        handledChord = null
        if (
          isExplicitEnterKey(event) &&
          !isImeOwnedKeyboardEvent(event) &&
          !composing &&
          sameChordModifiers(event, chord) &&
          withinWindow(now, chord.timeStamp, REDISPATCH_ABSORB_WINDOW_MS)
        ) {
          event.preventDefault?.()
          return true
        }
      }
      const imeOwned = composing || isImeOwnedKeyboardEvent(event)
      if (enter && imeOwned) {
        const mod = isMacPlatform() ? Boolean(event.metaKey) : Boolean(event.ctrlKey)
        pendingChord =
          mod && !event.repeat && isExplicitEnterKey(event)
            ? {
                altKey: Boolean(event.altKey),
                ctrlKey: Boolean(event.ctrlKey),
                metaKey: Boolean(event.metaKey),
                shiftKey: Boolean(event.shiftKey),
                timeStamp: now
              }
            : null
        return true
      }
      if (!MODIFIER_KEYS.has(event.key)) {
        generation += 1
        pendingChord = null
      }
      return false
    },
    onCompositionEnd: (
      event: ImeCompositionEndEvent
    ): ((beforeReplay?: () => void) => void) | undefined => {
      composing = false
      const chord = pendingChord
      pendingChord = null
      const now = event.timeStamp ?? 0
      if (
        !chord ||
        !event.data ||
        !HANGUL_ONLY.test(event.data) ||
        !withinWindow(now, chord.timeStamp, CHORD_COMMIT_WINDOW_MS)
      ) {
        return undefined
      }
      const target =
        event.target instanceof Element
          ? event.target
          : event.currentTarget instanceof Element
            ? event.currentTarget
            : null
      if (!target) {
        return undefined
      }
      handledChord = { ...chord, timeStamp: now }
      const replayGeneration = generation
      return (beforeReplay?: () => void) => {
        queueMicrotask(() => {
          if (replayGeneration !== generation || !target.isConnected) {
            return
          }
          beforeReplay?.()
          dispatching = true
          try {
            target.dispatchEvent(
              new KeyboardEvent('keydown', {
                key: 'Enter',
                code: 'Enter',
                altKey: chord.altKey,
                ctrlKey: chord.ctrlKey,
                metaKey: chord.metaKey,
                shiftKey: chord.shiftKey,
                bubbles: true,
                cancelable: true
              })
            )
          } finally {
            dispatching = false
          }
        })
      }
    },
    reset: () => {
      composing = false
      invalidate()
    },
    setComposing: (active: boolean) => {
      composing = active
      invalidate()
    }
  }
}

export function useImeEnterGestureOwnership(): ImeEnterGestureOwnership {
  return useMemo(() => createImeEnterGestureOwnership(), [])
}

/** Ignore candidate-confirming Enter in commit inputs; isComposing covers most browsers and keyCode 229 covers IMEs missing that flag. */
export function isImeCompositionKeyDown(event: ReactKeyboardEvent): boolean {
  return isImeOwnedKeyboardEvent(event)
}
