import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export type SettingsShellWidths = { compact: boolean; parentNarrow: boolean }
export type SettingsShellFocusKind = 'parent' | 'toggle' | 'aside' | 'other'
export type SettingsShellWidthCapture = {
  focused: HTMLElement | null
  token: number
  kind: SettingsShellFocusKind
}

// Compact below 40 rail + 280 nav + 400 content; the parent swap follows the content column (viewport - rail).
const COMPACT_QUERY = '(max-width: 719.98px)'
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
  /** Runs before a real change commits; may start new authority (a 720 crossing). */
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
      if (next.compact === current.compact && next.parentNarrow === current.parentNarrow) {
        // Same value (the second of two events in one frame, or a no-op resample): nothing to repair.
        captureRef.current = null
        return
      }
      if (!isEntry) {
        argsRef.current.onBeforeChange(next, current)
        const active = document.activeElement
        const focused = active instanceof HTMLElement ? active : null
        captureRef.current = {
          focused,
          token: argsRef.current.currentToken(),
          kind: focused ? argsRef.current.describeFocus(focused) : 'other'
        }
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
