import { useCallback, useEffect, useRef } from 'react'
import type { GestureResponderEvent } from 'react-native'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'

type KeyboardButtonPresses = ReturnType<typeof useKeyboardButtonPresses>

type Gesture = {
  element: Element
  key: string
  owner: number
  abandoned: boolean
  resetting: boolean
  forget: () => void
  detach: () => void
}

// One session repeat serves every key row it mounts (the phone bar and its ⋯ sheet), so the
// latest hold is tracked per session, keyed by its stable stop.
const repeatOwners = new WeakMap<() => void, { latest: number }>()
// The releases this hook shows react-native-web, which no gesture may take for its own.
const resetKeyups = new WeakSet<Event>()

// What a touch press began with: the mouse, or fingers on the key it pressed. Fingers are matched
// by what they touch, as react-native-web releases a touch press, never by identifier: it folds
// identifiers, so two fingers can share one.
type Contact = { mouse: true } | { mouse: false; key: Element }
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

function repeatOwner(stopRepeat: () => void) {
  let owner = repeatOwners.get(stopRepeat)
  if (!owner) {
    owner = { latest: 0 }
    repeatOwners.set(stopRepeat, owner)
  }
  return owner
}

/**
 * A key held from the keyboard repeats until react-native-web reports its release, but it only
 * hears Space come up on a button: once focus moves (or leaves the window) first, that release is
 * lost and the key would repeat on its own, stay pressed, and swallow its next press. Each such
 * gesture is tracked per key. If its key comes up elsewhere, it ends there. If its key loses focus
 * or the window blurs, it is abandoned: the repeat stops and never resumes, the auto-repeats and
 * release of that same physical press send nothing, and the next press is a fresh one. Either way
 * react-native-web is shown a release on the held key, so the key looks and behaves released.
 * A gesture stops the session's repeat only while its hold is the latest one, so it never ends a
 * touch hold or a later keyboard hold, in this row or another.
 */
export function useKeyboardHoldRelease(
  stopRepeat: () => void,
  keyboardPresses: KeyboardButtonPresses,
  disarm: (id: string) => void
) {
  const gesturesRef = useRef(new Map<string, Gesture>())
  const contactsRef = useRef(new Map<string, Contact | undefined>())
  // Each lift watch's unwatch, by the key whose press it ends.
  const liftWatchesRef = useRef(new Map<() => void, string>())
  const mountedRef = useRef(false)
  // Stable, so the ⌫ fit effect that depends on it runs only when ⌫ comes or goes.
  const drop = useCallback(
    (id: string) => {
      const gesture = gesturesRef.current.get(id)
      gesturesRef.current.delete(id)
      gesture?.detach()
      keyboardPresses.end(id)
    },
    [keyboardPresses]
  )
  // A key whose control left: its gesture, keyboard press, contact and lift watches go with it, so
  // none of them can reach the control that next shows that key.
  const retire = useCallback(
    (id: string) => {
      drop(id)
      contactsRef.current.delete(id)
      for (const [unwatch, watched] of liftWatchesRef.current) {
        if (watched === id) {
          unwatch()
        }
      }
    },
    [drop]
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
      for (const unwatch of liftWatches.keys()) {
        unwatch()
      }
    }
  }, [])
  const owner = repeatOwner(stopRepeat)
  const stopIfLatest = (gesture: Gesture) => {
    if (gesture.owner === owner.latest) {
      stopRepeat()
    }
  }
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
  // That release can also end another key's live touch press, through the listener an earlier
  // keyboard press left on it. react-native-web then ignores that press's own lift, so its hold
  // ends when that press would have: the mouse comes up, or no finger is left on the key, seen at
  // the next touch event, so a lift this misses still ends it. A finger lifting elsewhere, or a
  // newer hold, leaves it be. Removing the key or its row cancels the repeat anyway.
  const stopAtContactLift = (id: string, contact: Contact | undefined) => {
    if (!contact) {
      stopRepeat()
      return
    }
    const claim = owner.latest
    const watch = (event: Event) => {
      if (owner.latest !== claim) {
        unwatch()
      } else if (lifts(contact, event)) {
        unwatch()
        stopRepeat()
      }
    }
    const unwatch = () => {
      liftWatchesRef.current.delete(unwatch)
      for (const type of CONTACT_EVENTS) {
        document.removeEventListener(type, watch, true)
      }
      window.removeEventListener('blur', watch)
    }
    for (const type of CONTACT_EVENTS) {
      document.addEventListener(type, watch, true)
    }
    window.addEventListener('blur', watch)
    liftWatchesRef.current.set(unwatch, id)
  }
  // Ends a press that react-native-web lost; the row's stale press was used up by the reset.
  const recover = (id: string, gesture: Gesture) => {
    stopIfLatest(gesture)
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
    retire,
    /** A touch hold is starting: no keyboard gesture may stop its repeat. */
    claim: () => {
      owner.latest += 1
    },
    /** onPressOut. A row that has gone (its keys' listeners outlive it) stops nothing. */
    end: (id: string, event: unknown) => {
      if (!mountedRef.current) {
        return
      }
      const gesture = gesturesRef.current.get(id)
      if (!gesture) {
        // A touch press, even one a stale keyboard release ended.
        keyboardPresses.release(id)
        if (event instanceof Event && resetKeyups.has(event)) {
          stopAtContactLift(id, contactsRef.current.get(id))
        } else {
          stopRepeat()
        }
        return
      }
      if (gesture.resetting || gesture.abandoned) {
        return
      }
      gesturesRef.current.delete(id)
      gesture.detach()
      stopIfLatest(gesture)
      keyboardPresses.release(id)
    },
    /**
     * onPressIn of a held key, read during that event: a keydown starts a keyboard gesture, a touch
     * takes the key over. `forget` drops the press's prepared sender once a lost press is recovered.
     */
    pressIn: (id: string, event: GestureResponderEvent, forget: () => void) => {
      drop(id)
      if (event.type !== 'keydown') {
        contactsRef.current.set(id, contactOf(event))
        return
      }
      owner.latest += 1
      // Keys only press from a keyboard on the page; the native app has no document to listen on.
      if (!hasDom()) {
        return
      }
      const target: unknown = event.currentTarget
      const element = target instanceof Element ? target : document.activeElement
      const native: unknown = event.nativeEvent
      // Enter is a valid release on any target, so it stands in if the key can't be read.
      const key = native instanceof KeyboardEvent ? native.key : 'Enter'
      if (!element) {
        return
      }
      const gesture: Gesture = {
        element,
        key,
        owner: owner.latest,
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
