import { useEffect, useState } from 'react'
import { Dimensions, Keyboard, type KeyboardEvent, type KeyboardMetrics } from 'react-native'
import {
  lastKeyboardMove,
  type KeyboardMove
} from '../../../modules/orca-mobile-web-shell/src/keyboard-motion'
import { subscribeKeyboardInset } from '../../layout/reserved-regions'
import { hostOs } from '../host-os'

const IOS_KEYBOARD_MOTION_MS = 250
export type KeyboardMotion = { ms: number; passedMs: number; startedAt?: number }
let androidMove: KeyboardMove | null = null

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

// Android's events come as the keyboard starts to move, and leave the duration out.
function motionMsOf(event: KeyboardEvent): number {
  if (hostOs() === 'ios') {
    return event.duration
  }
  androidMove = lastKeyboardMove()
  return keyboardMotionMs()
}

// Use iOS will-events to animate with the keyboard, Android did-events where will-events do not exist.
export function useKeyboardOcclusion(): number {
  const [height, setHeight] = useState(0)
  useEffect(
    () =>
      subscribeSoftKeyboard(
        (next) => setHeight(Math.max(0, next)),
        () => setHeight(0)
      ),
    []
  )
  return height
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
// Undefined until the first keyboard event.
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
    reportHeight(keyboardWindowOverlap(event.endCoordinates), motionMsOf(event))
  })
  Keyboard.addListener(hideEvent, (event) => {
    const duration = motionMsOf(event)
    hiding = true
    // A sheet mounting between iOS willHide and didHide would otherwise seed from stale metrics.
    reportedHeight = 0
    pending = null
    for (const subscriber of subscribers) {
      subscriber.onHide(duration)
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

// Seed late subscribers from metrics until we have observed a frame or a hide.
export function currentSoftKeyboardHeight(): number {
  const metrics = Keyboard.metrics()
  // The metrics frame goes stale when a resize moves the window; the reported height does not.
  return metrics ? (reportedHeight ?? keyboardWindowOverlap(metrics)) : 0
}

// The keyboard's own height, even outside the window; the web sibling returns null when zoom hides it.
export function measuredSoftKeyboardHeight(): number | null {
  return Keyboard.metrics()?.height ?? 0
}

/** How long the keyboard still takes to reach the height last reported. */
export function keyboardMotionMs(): number {
  return hostOs() === 'ios'
    ? IOS_KEYBOARD_MOTION_MS
    : androidMove === null
      ? 0
      : Math.max(0, androidMove.startedAt + androidMove.ms - Date.now())
}

/** What the app draws starts with the keys; only the page can be told late, and joins them part-way. */
export function keyboardMotion(_riding?: KeyboardMotion): KeyboardMotion {
  return { ms: keyboardMotionMs(), passedMs: 0 }
}

/** The move to the height last reported, for the page to join it where it is; undefined on iOS. */
export function keyboardMove(): KeyboardMove | undefined {
  return androidMove ?? undefined
}

/** The app hears its own keyboard close; the page's sibling moves ahead of the news. */
export function dismissKeyboard(): void {
  Keyboard.dismiss()
}
