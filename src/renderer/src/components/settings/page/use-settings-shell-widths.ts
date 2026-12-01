import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export type SettingsShellWidths = { compact: boolean; parentNarrow: boolean }
export type SettingsShellFocusKind = 'parent' | 'toggle' | 'aside' | 'overlay' | 'other'
export type SettingsShellWidthCapture = {
  focused: HTMLElement | null
  token: number
  kind: SettingsShellFocusKind
  /** The committed widths when the owner was recorded. */
  from: SettingsShellWidths
}

const sameWidths = (a: SettingsShellWidths, b: SettingsShellWidths): boolean =>
  a.compact === b.compact && a.parentNarrow === b.parentNarrow

/**
 * The capture to hold after one media-query notification. The pre-hide owner is recorded once and kept
 * until a commit consumes it: an equal second event in the same frame keeps it, a later crossing before
 * that commit keeps its owner but takes the newest token, and a return to the recorded widths drops it.
 */
export function nextSettingsShellWidthCapture(
  pending: SettingsShellWidthCapture | null,
  committed: SettingsShellWidths,
  next: SettingsShellWidths,
  record: () => Omit<SettingsShellWidthCapture, 'from'>
): SettingsShellWidthCapture | null {
  if (sameWidths(next, committed)) {
    return pending
  }
  if (!pending) {
    return { ...record(), from: committed }
  }
  if (sameWidths(next, pending.from)) {
    return null
  }
  return { ...pending, token: record().token }
}

// Compact below 800 CSS px (40 rail + 280 nav + a 480 content column; UX raised it from 720 so wide
// cards never get cramped). The parent swap follows the content column (viewport - rail).
const SETTINGS_COMPACT_MAX_WIDTH = 800
const COMPACT_QUERY = `(max-width: ${SETTINGS_COMPACT_MAX_WIDTH - 0.02}px)`
const narrowQuery = (railWidth: number): string => `(max-width: ${399.98 + railWidth}px)`

function read(railWidth: number): SettingsShellWidths {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return { compact: false, parentNarrow: false }
  }
  return {
    compact: window.matchMedia(COMPACT_QUERY).matches,
    parentNarrow: window.matchMedia(narrowQuery(railWidth)).matches
  }
}

/**
 * Both shell width boundaries in one handler. Each real change records the focused element and the
 * action token *before* the single commit that may hide it, so the shell can repair a lost owner.
 * Two crossing-only media listeners; no ResizeObserver, no idle work.
 */
export function useSettingsShellWidths(args: {
  railWidth: number
  /** Runs before a real change commits; may start new authority (a compact crossing). */
  onBeforeChange: (next: SettingsShellWidths, current: SettingsShellWidths) => void
  currentToken: () => number
  describeFocus: (focused: HTMLElement) => SettingsShellFocusKind
}): { state: SettingsShellWidths; takeCapture: () => SettingsShellWidthCapture | null } {
  const { railWidth } = args
  const [state, setState] = useState(() => read(railWidth))
  const committedRef = useRef(state)
  const captureRef = useRef<SettingsShellWidthCapture | null>(null)
  const argsRef = useRef(args)
  useLayoutEffect(() => {
    argsRef.current = args
  })

  const apply = useCallback(
    (compactMQ: MediaQueryList, narrowMQ: MediaQueryList, isEntry: boolean) => {
      const next = { compact: compactMQ.matches, parentNarrow: narrowMQ.matches }
      const current = committedRef.current
      if (sameWidths(next, current)) {
        // The second of two events in one frame, or a no-op resample: a pending capture stays.
        return
      }
      if (!isEntry) {
        argsRef.current.onBeforeChange(next, current)
        captureRef.current = nextSettingsShellWidthCapture(
          captureRef.current,
          current,
          next,
          () => {
            const active = document.activeElement
            const focused = active instanceof HTMLElement ? active : null
            return {
              focused,
              token: argsRef.current.currentToken(),
              kind: focused ? argsRef.current.describeFocus(focused) : 'other'
            }
          }
        )
      }
      committedRef.current = next
      setState(next)
    },
    []
  )

  const mountedRef = useRef(false)
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return
    }
    const compactMQ = window.matchMedia(COMPACT_QUERY)
    const narrowMQ = window.matchMedia(narrowQuery(railWidth))
    const onChange = (): void => apply(compactMQ, narrowMQ, false)
    compactMQ.addEventListener('change', onChange)
    narrowMQ.addEventListener('change', onChange)
    // Resample on subscribe: the first is entry, a rail change is a real (captured) change.
    apply(compactMQ, narrowMQ, !mountedRef.current)
    mountedRef.current = true
    return () => {
      compactMQ.removeEventListener('change', onChange)
      narrowMQ.removeEventListener('change', onChange)
    }
  }, [apply, railWidth])

  const takeCapture = useCallback((): SettingsShellWidthCapture | null => {
    const capture = captureRef.current
    captureRef.current = null
    return capture
  }, [])

  return { state, takeCapture }
}
