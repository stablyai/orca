import { useCallback, useEffect, useRef } from 'react'
import type { GestureResponderEvent } from 'react-native'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'

type KeyboardButtonPresses = ReturnType<typeof useKeyboardButtonPresses>

// Ends the hold that one press started, and nothing a later press started. A control passes one
// per press, a no-op until that press holds; a key with no repeat (the open keys) passes none.
type StopOwnHold = (() => void) | undefined

type Gesture = {
  element: Element
  key: string
  stopOwnHold: StopOwnHold
  abandoned: boolean
  resetting: boolean
  forget: () => void
  detach: () => void
}

// The releases this hook shows react-native-web, which no gesture may take for its own.
const resetKeyups = new WeakSet<Event>()

// What a touch press began with: the mouse, or fingers on the key it pressed. Fingers are matched
// by what they touch, as react-native-web releases a touch press, never by identifier: it folds
// identifiers, so two fingers can share one.
type Contact = { mouse: true } | { mouse: false; key: Element }
// A press that is not a live keyboard gesture: its contact, and the stop for its own hold.
type PointerPress = { contact: Contact | undefined; stopOwnHold: StopOwnHold }
type LiftWatch = { unwatch: () => void; stopOwnHold: StopOwnHold }
// The touch and mouse events react-native-web presses with; a window blur ends a press too.
const CONTACT_EVENTS = ['touchstart', 'touchend', 'touchcancel', 'mouseup', 'dragstart'] as const
const isTouchEvent = (event: Event): event is TouchEvent =>
  typeof TouchEvent !== 'undefined' && event instanceof TouchEvent

function contactOf(event: GestureResponderEvent): Contact | undefined {
  const native: unknown = event.nativeEvent
  const key: unknown = event.currentTarget
  if (typeof native !== 'object' || native === null || !('type' in native)) {
    return undefined
  }
  if (native.type === 'mousedown') {
    return { mouse: true }
  }
  return native.type === 'touchstart' && key instanceof Element ? { mouse: false, key } : undefined
}

/** Whether this event ends the press `contact` began: no finger is left on its key. */
function lifts(contact: Contact, event: Event): boolean {
  if (event.type === 'blur') {
    return true
  }
  if (contact.mouse) {
    return event.type === 'mouseup' || event.type === 'dragstart'
  }
  // Mouse events after a finger's tap elsewhere are not this press's lift.
  return (
    isTouchEvent(event) &&
    !Array.from(event.touches).some(
      (touch) => touch.target instanceof Node && contact.key.contains(touch.target)
    )
  )
}

const hasDom = () => typeof document !== 'undefined' && typeof window !== 'undefined'
const isSpace = (key: string) => key === ' ' || key === 'Spacebar'
const sameKey = (a: string, b: string) => a === b || (isSpace(a) && isSpace(b))
const inside = (element: Element, target: EventTarget | null) =>
  target instanceof Node && element.contains(target)
const isKeyRelease = (event: unknown) =>
  typeof event === 'object' && event !== null && 'type' in event && event.type === 'keyup'

/**
 * A key held from the keyboard repeats until react-native-web reports its release, but it only
 * hears Space come up on a button: once focus moves (or leaves the window) first, that release is
 * lost and the key would repeat on its own, stay pressed, and swallow its next press. Each such
 * gesture is tracked per key. If its key comes up elsewhere, it ends there. If its key loses focus
 * or the window blurs, it is abandoned: the repeat stops and never resumes, the auto-repeats and
 * release of that same physical press send nothing, and the next press is a fresh one. Either way
 * react-native-web is shown a release on the held key, so the key looks and behaves released.
 * Every release, recovery and lift ends only the hold of the press it belongs to, through the stop
 * that press passed in: never a touch hold, a later press or another key's hold.
 */
export function useKeyboardHoldRelease(
  keyboardPresses: KeyboardButtonPresses,
  disarm: (id: string) => void
) {
  const gesturesRef = useRef(new Map<string, Gesture>())
  const pointerPressesRef = useRef(new Map<string, PointerPress>())
  const liftWatchesRef = useRef(new Map<string, Set<LiftWatch>>())
  const mountedRef = useRef(false)
  // Stable, so an effect that depends on it runs only when its keys come or go.
  const drop = useCallback(
    (id: string) => {
      const gesture = gesturesRef.current.get(id)
      gesturesRef.current.delete(id)
      gesture?.detach()
      // A dropped keyboard press can no longer hear its release, so its own hold ends with it.
      gesture?.stopOwnHold?.()
      keyboardPresses.end(id)
    },
    [keyboardPresses]
  )
  useEffect(() => {
    const gestures = gesturesRef.current
    const liftWatches = liftWatchesRef.current
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      for (const gesture of gestures.values()) {
        gesture.detach()
      }
      gestures.clear()
      for (const watches of liftWatches.values()) {
        for (const watch of watches) {
          watch.unwatch()
        }
      }
      liftWatches.clear()
    }
  }, [])
  // An untrusted keyup has no default action; react-native-web sees a valid release on the key.
  // The gesture stays recorded and marked meanwhile, so the onPressOut it causes stops nothing,
  // and the key is held as a keyboard press through it, so the onPress a row key gets for that
  // release sends nothing either.
  const resetResponder = (id: string, gesture: Gesture) => {
    if (!gesture.element.isConnected) {
      return
    }
    const keyup = new KeyboardEvent('keyup', { key: gesture.key, bubbles: true })
    resetKeyups.add(keyup)
    gesture.resetting = true
    keyboardPresses.start(id)
    try {
      gesture.element.dispatchEvent(keyup)
    } finally {
      gesture.resetting = false
    }
  }
  // A keyup (that reset, or an older keyboard press's late release) can also end a live touch
  // press, through the listener an earlier keyboard press left on its key. react-native-web then
  // ignores that press's own lift, so its hold ends when that press would have: the mouse comes
  // up, or no finger is left on the key, seen at the next touch event, so a lift this misses still
  // ends it. The watch keeps the stop of the press it watches, so a later press is never ended by
  // it; removing the key ends it too.
  const stopAtContactLift = (id: string, { contact, stopOwnHold }: PointerPress) => {
    if (!contact) {
      stopOwnHold?.()
      return
    }
    const watches = liftWatchesRef.current.get(id) ?? new Set<LiftWatch>()
    liftWatchesRef.current.set(id, watches)
    const watch = (event: Event) => {
      if (lifts(contact, event)) {
        liftWatch.unwatch()
        stopOwnHold?.()
      }
    }
    const liftWatch: LiftWatch = {
      stopOwnHold,
      unwatch: () => {
        watches.delete(liftWatch)
        if (watches.size === 0 && liftWatchesRef.current.get(id) === watches) {
          liftWatchesRef.current.delete(id)
        }
        for (const type of CONTACT_EVENTS) {
          document.removeEventListener(type, watch, true)
        }
        window.removeEventListener('blur', watch)
      }
    }
    for (const type of CONTACT_EVENTS) {
      document.addEventListener(type, watch, true)
    }
    window.addEventListener('blur', watch)
    watches.add(liftWatch)
  }
  // Ends a press that react-native-web lost; the row's stale press was used up by the reset.
  const recover = (id: string, gesture: Gesture) => {
    gesture.stopOwnHold?.()
    resetResponder(id, gesture)
    keyboardPresses.release(id)
    gesture.forget()
    disarm(id)
  }
  // Swallows a click the page may still dispatch for this one event.
  const suppressClick = (id: string, event: Event) => {
    event.preventDefault()
    keyboardPresses.start(id)
    keyboardPresses.release(id)
  }
  return {
    drop,
    /**
     * The control showing `id` left: end exactly what its presses still hold here (a keyboard
     * gesture, a touch press, a lift watch) and their holds. Safe to call again.
     */
    retire: (id: string) => {
      drop(id)
      pointerPressesRef.current.get(id)?.stopOwnHold?.()
      pointerPressesRef.current.delete(id)
      for (const watch of liftWatchesRef.current.get(id) ?? []) {
        watch.unwatch()
        watch.stopOwnHold?.()
      }
    },
    /**
     * onPressOut. A row that has gone (its keys' listeners outlive it) stops nothing. A keyup ends
     * the key's keyboard gesture; with none, it ends the touch press at its contact's lift. Any
     * other release ends the touch press now. Each ends only the hold of the press it ends.
     */
    end: (id: string, event: unknown) => {
      if (!mountedRef.current) {
        return
      }
      const keyRelease = isKeyRelease(event)
      const gesture = keyRelease ? gesturesRef.current.get(id) : undefined
      if (gesture) {
        if (gesture.resetting || gesture.abandoned) {
          return
        }
        gesturesRef.current.delete(id)
        gesture.detach()
        gesture.stopOwnHold?.()
        keyboardPresses.release(id)
        return
      }
      if (!gesturesRef.current.has(id)) {
        // A touch press, even one a stale keyboard release ended.
        keyboardPresses.release(id)
      }
      const press = pointerPressesRef.current.get(id)
      if (!press) {
        return
      }
      pointerPressesRef.current.delete(id)
      if (keyRelease) {
        // A keyboard release (an older press's, or a reset) ended this touch press early.
        stopAtContactLift(id, press)
      } else {
        press.stopOwnHold?.()
      }
    },
    /**
     * onPressIn of a held key, read during that event: a keydown starts a keyboard gesture, a touch
     * takes the key over. `forget` drops the press's prepared sender once a lost press is
     * recovered; `stopOwnHold` ends this press's own hold, a no-op until it holds.
     */
    pressIn: (
      id: string,
      event: GestureResponderEvent,
      forget: () => void,
      stopOwnHold?: () => void
    ) => {
      drop(id)
      if (event.type !== 'keydown') {
        // The touch press this replaces is over; a hold it left ends with it.
        pointerPressesRef.current.get(id)?.stopOwnHold?.()
        if (stopOwnHold) {
          pointerPressesRef.current.set(id, { contact: contactOf(event), stopOwnHold })
        } else {
          // A key with no hold of its own has nothing for its release to end.
          pointerPressesRef.current.delete(id)
        }
        return
      }
      const target: unknown = event.currentTarget
      // Keys only press from a keyboard on the page; the native app has no document to listen on.
      const element = !hasDom() ? null : target instanceof Element ? target : document.activeElement
      if (!element) {
        // No gesture can hear this press's release, so whichever release comes ends its hold.
        if (stopOwnHold) {
          pointerPressesRef.current.set(id, { contact: undefined, stopOwnHold })
        }
        return
      }
      const native: unknown = event.nativeEvent
      // Enter is a valid release on any target, so it stands in if the key can't be read.
      const key = native instanceof KeyboardEvent ? native.key : 'Enter'
      const gesture: Gesture = {
        element,
        key,
        stopOwnHold,
        abandoned: false,
        resetting: false,
        forget,
        detach: () => {}
      }
      const finish = () => {
        if (gesturesRef.current.get(id) === gesture) {
          gesturesRef.current.delete(id)
        }
        gesture.detach()
      }
      const onKeyUp = (keyup: KeyboardEvent) => {
        if (resetKeyups.has(keyup) || !sameKey(keyup.key, key)) {
          return
        }
        if (gesture.abandoned) {
          // The abandoned press's own release: Space's activation must not press the key now.
          if (inside(element, keyup.target)) {
            suppressClick(id, keyup)
          }
          finish()
        } else if (!inside(element, keyup.target)) {
          recover(id, gesture)
          finish()
        }
      }
      const onKeyDown = (keydown: KeyboardEvent) => {
        if (!gesture.abandoned || !sameKey(keydown.key, key)) {
          return
        }
        if (!keydown.repeat) {
          finish()
        } else if (inside(element, keydown.target)) {
          // Still the abandoned press: no native Enter click, no new press.
          suppressClick(id, keydown)
          keydown.stopPropagation()
        }
      }
      const abandon = (focus: Event) => {
        if (
          gesture.abandoned ||
          (focus instanceof FocusEvent && inside(element, focus.relatedTarget))
        ) {
          return
        }
        gesture.abandoned = true
        element.removeEventListener('focusout', abandon)
        window.removeEventListener('blur', abandon)
        recover(id, gesture)
      }
      document.addEventListener('keyup', onKeyUp, true)
      document.addEventListener('keydown', onKeyDown, true)
      element.addEventListener('focusout', abandon)
      window.addEventListener('blur', abandon)
      gesture.detach = () => {
        document.removeEventListener('keyup', onKeyUp, true)
        document.removeEventListener('keydown', onKeyDown, true)
        element.removeEventListener('focusout', abandon)
        window.removeEventListener('blur', abandon)
      }
      gesturesRef.current.set(id, gesture)
    }
  }
}
