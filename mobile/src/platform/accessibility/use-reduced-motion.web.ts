import { useSyncExternalStore } from 'react'

// The WebView reports the system setting synchronously: iOS Reduce Motion in WKWebView, "Remove
// animations" in Android's WebView.
const query =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null

function subscribe(listener: () => void): () => void {
  query?.addEventListener('change', listener)
  return () => query?.removeEventListener('change', listener)
}

/** For imperative page code (compositor motion) that runs outside a render. */
export function readReduceMotion(): boolean {
  return query?.matches ?? false
}

/** The system's Reduce Motion, known on the first render and updated when it changes. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribe, readReduceMotion, readReduceMotion)
}

/** @deprecated Use `useReduceMotion`; it never reports "unknown". */
export const useReducedMotionEnabled: () => boolean | null = useReduceMotion
