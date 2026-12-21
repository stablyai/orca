import { useEffect, useState } from 'react'
import { Dimensions, Keyboard } from 'react-native'
import { subscribeReservedRegionChanges } from '../../layout/reserved-regions'
import { hostOs } from '../host-os'

export type SoftKeyboardState = { readonly height: number; readonly visible: boolean }

const CLOSED: SoftKeyboardState = { height: 0, visible: false }

// Computes true iOS window overlap instead of raw endCoordinates.height (which stays full height while dragged down).
export function iosKeyboardWindowOverlap(
  endCoordinates: { readonly screenY?: number; readonly height: number },
  windowHeight: number
): number {
  const { screenY, height } = endCoordinates
  if (!Number.isFinite(height) || height <= 0) {
    return 0
  }
  if (
    typeof screenY !== 'number' ||
    !Number.isFinite(screenY) ||
    !Number.isFinite(windowHeight) ||
    windowHeight <= 0
  ) {
    return height
  }
  if (screenY >= windowHeight || screenY + height <= 0) {
    return 0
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

function observeSoftKeyboard(): void {
  if (observing) {
    return
  }
  observing = true
  const showEvent = hostOs() === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'
  const hideEvent = hostOs() === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'
  let hiding = false
  let visible = false
  let transientDrag = false
  const reportHeight = (height: number, duration: number) => {
    for (const subscriber of subscribers) {
      subscriber.onShow(height, duration)
    }
  }
  // App-lifetime observation preserves explicit hide even between subscriber mounts.
  Keyboard.addListener(showEvent, (event) => {
    hiding = false
    visible = true
    transientDrag = false
    const height =
      hostOs() === 'ios'
        ? iosKeyboardWindowOverlap(event.endCoordinates, Dimensions.get('window').height)
        : event.endCoordinates.height
    reportHeight(height, event.duration)
  })
  Keyboard.addListener(hideEvent, (event) => {
    hiding = true
    visible = false
    transientDrag = false
    for (const subscriber of subscribers) {
      subscriber.onHide(event.duration)
    }
  })
  if (hostOs() === 'ios') {
    Keyboard.addListener('keyboardWillChangeFrame', (event) => {
      const overlap = iosKeyboardWindowOverlap(
        event.endCoordinates,
        Dimensions.get('window').height
      )
      // Hide frames keep a height; only show can reopen after an explicit hide.
      if (hiding || overlap <= 0) {
        return
      }
      // Keep duration-0 partial drag overlap frames off the settled React/bridge path.
      if (visible && event.duration <= 0) {
        transientDrag = true
        return
      }
      transientDrag = false
      reportHeight(overlap, event.duration)
    })
    subscribeReservedRegionChanges(({ keyboardInset }) => {
      if (visible && !transientDrag && keyboardInset !== undefined && keyboardInset > 0) {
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
  const metrics = Keyboard.metrics()
  if (!metrics) {
    return 0
  }
  return hostOs() === 'ios'
    ? iosKeyboardWindowOverlap(metrics, Dimensions.get('window').height)
    : metrics.height
}

// Native keyboard events always report a height; the web sibling returns null when zoom hides it.
export function measuredSoftKeyboardHeight(): number | null {
  return currentSoftKeyboardHeight()
}

export function useKeyboardOcclusion(): number {
  return useSoftKeyboard().height
}
