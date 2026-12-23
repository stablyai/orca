import { useEffect, useState } from 'react'
import { Dimensions, Keyboard } from 'react-native'
import { subscribeReservedRegionChanges } from '../../layout/reserved-regions'
import { hostOs } from '../host-os'

export type SoftKeyboardState = { readonly height: number; readonly visible: boolean }

const CLOSED: SoftKeyboardState = { height: 0, visible: false }

// Computes true iOS window overlap instead of raw endCoordinates.height (which stays full height while dragged down).
// screenY is a screen coordinate: an iPad window shorter than the screen has an unknown offset, so it keeps the raw height.
export function iosKeyboardWindowOverlap(
  { screenY, height }: { readonly screenY?: number; readonly height: number },
  windowHeight: number,
  screenHeight: number = windowHeight
): number {
  if (!Number.isFinite(height) || height <= 0) {
    return 0
  }
  if (
    typeof screenY !== 'number' ||
    !Number.isFinite(screenY) ||
    !Number.isFinite(windowHeight) ||
    windowHeight <= 0 ||
    windowHeight < screenHeight
  ) {
    return height
  }
  return Math.max(0, Math.min(windowHeight, screenY + height) - Math.max(0, screenY))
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
let interactiveDragActive = false

const iosOverlapNow = (frame: { readonly screenY?: number; readonly height: number }): number =>
  iosKeyboardWindowOverlap(frame, Dimensions.get('window').height, Dimensions.get('screen').height)
let flushInteractiveDrag: (() => void) | null = null

export function setInteractiveKeyboardDragActive(active: boolean): void {
  const next = hostOs() === 'ios' && active
  if (interactiveDragActive !== next) {
    interactiveDragActive = next
    if (!next) {
      flushInteractiveDrag?.()
    }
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
  let visible = false
  let pending: (() => void) | null = null
  const reportHeight = (height: number, duration: number) => {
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
    visible = true
    reportHeight(
      hostOs() === 'ios' ? iosOverlapNow(event.endCoordinates) : event.endCoordinates.height,
      event.duration
    )
  })
  Keyboard.addListener(hideEvent, (event) => {
    hiding = true
    visible = false
    pending = null
    for (const subscriber of subscribers) {
      subscriber.onHide(event.duration)
    }
  })
  if (hostOs() === 'ios') {
    Keyboard.addListener('keyboardWillChangeFrame', (event) => {
      const { screenY, height } = event.endCoordinates
      const overlap = iosOverlapNow(event.endCoordinates)
      // Hide frames keep a height; only show can reopen after an explicit hide.
      if (
        hiding ||
        overlap <= 0 ||
        screenY >= Dimensions.get('window').height ||
        screenY + height <= 0
      ) {
        return
      }
      reportHeight(overlap, event.duration)
    })
    subscribeReservedRegionChanges(({ keyboardInset }) => {
      if (visible && keyboardInset !== undefined && keyboardInset > 0) {
        reportHeight(keyboardInset, 0)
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
  const m = Keyboard.metrics()
  return !m ? 0 : hostOs() === 'ios' ? iosOverlapNow(m) : m.height
}

// Native keyboard events always report a height; the web sibling returns null when zoom hides it.
export function measuredSoftKeyboardHeight(): number | null {
  return currentSoftKeyboardHeight()
}

export function useKeyboardOcclusion(): number {
  return useSoftKeyboard().height
}
