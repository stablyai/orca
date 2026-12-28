import { useEffect, useState } from 'react'
import { AppState, Dimensions, Keyboard, type KeyboardMetrics } from 'react-native'
import { subscribeKeyboardInset } from '../../layout/reserved-regions'
import { hostOs } from '../host-os'

export type SoftKeyboardState = { readonly height: number; readonly visible: boolean }

const CLOSED: SoftKeyboardState = { height: 0, visible: false }

// iOS frames are window-relative, and a resized iPad window can leave some or all of the keyboard outside it.
function keyboardWindowOverlap({ screenX, screenY, width, height }: KeyboardMetrics): number {
  if (hostOs() !== 'ios') {
    return height
  }
  const window = Dimensions.get('window')
  if (screenX >= window.width || screenX + width <= 0) {
    return 0
  }
  return Math.max(0, Math.min(window.height, screenY + height) - Math.max(0, screenY))
}

// Use iOS will-events to animate with the keyboard, Android did-events where will-events do not exist. Share one subscription for height and visibility.
export function useSoftKeyboard(): SoftKeyboardState {
  const [keyboard, setKeyboard] = useState<SoftKeyboardState>(CLOSED)

  useEffect(
    () =>
      // Keep visibility independent of height: a reported zero-height keyboard must still suppress terminal refits.
      subscribeSoftKeyboard(
        (height) => setKeyboard({ height: Math.max(0, height), visible: true }),
        () => setKeyboard(CLOSED)
      ),
    []
  )

  return keyboard
}

/**
 * The keyboard as events, for a consumer that animates with each one (the event's `duration`) rather
 * than rendering from state. iOS is told `will`, Android `did`.
 */
type KeyboardSubscriber = {
  onShow: (height: number, duration: number) => void
  onHide: (duration: number) => void
}
const subscribers = new Set<KeyboardSubscriber>()
let observing = false
// Undefined while hidden, or until the first event.
let reportedHeight: number | undefined
let interactiveDragActive = false
let flushInteractiveDrag: (() => void) | null = null

/** While a finger drags the iOS keyboard, hold height reports: the page follows the drag natively, and gets the last one after. */
export function setInteractiveKeyboardDragActive(active: boolean): void {
  interactiveDragActive = hostOs() === 'ios' && active
  if (!interactiveDragActive) {
    flushInteractiveDrag?.()
  }
}

function observeSoftKeyboard(): void {
  if (observing) {
    return
  }
  observing = true
  const showEvent = hostOs() === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'
  const hideEvent = hostOs() === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'
  let hiding = false
  let pending: (() => void) | null = null
  const reportHeight = (height: number, duration: number) => {
    // Set while held too: later drag frames are compared with the newest height, not the last one given out.
    reportedHeight = height
    if (interactiveDragActive) {
      pending = () => reportHeight(height, duration)
      return
    }
    for (const subscriber of subscribers) {
      subscriber.onShow(height, duration)
    }
  }
  flushInteractiveDrag = () => {
    const next = pending
    pending = null
    next?.()
  }
  // App-lifetime observation preserves explicit hide even between subscriber mounts.
  Keyboard.addListener(showEvent, (event) => {
    hiding = false
    reportHeight(keyboardWindowOverlap(event.endCoordinates), event.duration)
  })
  Keyboard.addListener(hideEvent, (event) => {
    hiding = true
    reportedHeight = undefined
    pending = null
    for (const subscriber of subscribers) {
      subscriber.onHide(event.duration)
    }
  })
  // The OS hides the keyboard on background without always posting a hide event. Clear the stale
  // height so bottom bars and the keyboard toggle do not keep treating it as open after resume.
  AppState.addEventListener('change', (state) => {
    if (state !== 'background') {
      return
    }
    hiding = false
    interactiveDragActive = false
    reportedHeight = undefined
    pending = null
    for (const subscriber of subscribers) {
      subscriber.onHide(0)
    }
  })
  if (hostOs() === 'ios') {
    const correctHeight = (height: number, duration: number) => {
      const changed = height !== (reportedHeight ?? 0)
      reportedHeight = height
      if (changed) {
        reportHeight(height, duration)
      }
    }
    Keyboard.addListener('keyboardWillChangeFrame', (event) => {
      const overlap = keyboardWindowOverlap(event.endCoordinates)
      // No overlap can be a dismissal ahead of its hide; the native inset reports a keyboard that moved outside.
      if (!hiding && overlap > 0) {
        correctHeight(overlap, event.duration)
      }
    })
    // iPadOS posts only this for a keyboard outside the window, sometimes after a willShow with a wrong frame.
    Keyboard.addListener('keyboardDidShow', (event) => {
      // An interrupted opening settles with no height just before its hide.
      if (event.endCoordinates.height > 0) {
        hiding = false
        correctHeight(keyboardWindowOverlap(event.endCoordinates), event.duration)
      }
    })
    subscribeKeyboardInset((keyboardInset) => {
      if (!hiding) {
        correctHeight(keyboardInset, 0)
      }
    })
  }
}

export function subscribeSoftKeyboard(
  onShow: (height: number, duration: number) => void,
  onHide: (duration: number) => void
): () => void {
  const subscriber = { onShow, onHide }
  subscribers.add(subscriber)
  observeSoftKeyboard()
  return () => {
    subscribers.delete(subscriber)
  }
}

// Seed late subscribers from metrics; iOS can still report open between willHide and didHide.
export function currentSoftKeyboardHeight(): number {
  const metrics = Keyboard.metrics()
  // The metrics frame goes stale when a resize moves the window; the reported height does not.
  return metrics ? (reportedHeight ?? keyboardWindowOverlap(metrics)) : 0
}

// The keyboard's own height, even outside the window; the web sibling returns null when zoom hides it.
export function measuredSoftKeyboardHeight(): number | null {
  return Keyboard.metrics()?.height ?? 0
}

export function useKeyboardOcclusion(): number {
  return useSoftKeyboard().height
}
