import { useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'

// Read once for the app and kept live. Until the OS answers, the launch-time value Reanimated's
// native module put on the JS global (what its useReducedMotion returns) keeps the first render
// right; pages read the WebView's media query instead.
declare global {
  // Set by Reanimated's native module when it installs (RNRuntimeDecorator.cpp).
  var _REANIMATED_IS_REDUCED_MOTION: boolean | undefined
}

let live: boolean | null = null
let reading = false
const listeners = new Set<() => void>()

function update(next: boolean): void {
  if (live === next) {
    return
  }
  live = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  if (!reading) {
    reading = true
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(update)
      .catch(() => undefined)
    AccessibilityInfo.addEventListener('reduceMotionChanged', update)
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const read = () => live ?? globalThis._REANIMATED_IS_REDUCED_MOTION === true

/** The system's Reduce Motion, known on the first render and updated when it changes. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribe, read, read)
}

/** @deprecated Use `useReduceMotion`; it never reports "unknown". */
export const useReducedMotionEnabled: () => boolean | null = useReduceMotion
