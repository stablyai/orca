import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { MobileWebShellFailureReason } from '../../../modules/orca-mobile-web-shell/src/load-state'
import { setForegroundTimer } from '../session/foreground-timer'

// Counted only in the foreground. A cold page draws in about a second; past this the user needs a screen.
const FIRST_PAINT_DEADLINE_MS = 5_000

// A page that ran this long between two crashes is worth starting again; one that did not would loop.
const FAULT_MEMORY_MS = 5 * 60_000

// The system may take a page off screen any number of times, but not before it has ever drawn.
const MAX_UNPAINTED_LOSSES = 3

/** The page did not draw in time, which can be a busy phone, so it proves nothing about the build. */
export const APP_PAGE_STALLED = 'stalled'

/** Whether another launch of this build would fail the same way, so it must not be opened again. */
export function buildIsAtFault(reason: string): boolean {
  return reason.startsWith('page-fault') || reason.startsWith('route-refused')
}

/** Starts a failed page again while that can help, then hands over to the app's own screen. */
export function usePageRecovery(args: {
  inView: boolean
  /** A new document, for a page whose old one is gone. */
  restart: () => void
  giveUp: (reason: string) => void
}) {
  const latest = useRef(args)
  useLayoutEffect(() => {
    latest.current = args
  })
  const [documents, setDocuments] = useState(0)
  const painted = useRef(false)
  const lastFaultAt = useRef<number | null>(null)
  const failedOnce = useRef(false)
  const losses = useRef(0)
  // The system took it while nobody was looking; loading it then would only have it taken again.
  const owed = useRef(false)

  const restart = useCallback((): void => {
    owed.current = false
    painted.current = false
    setDocuments((count) => count + 1)
    latest.current.restart()
  }, [])
  const restartInView = useCallback((): void => {
    if (latest.current.inView && AppState.currentState === 'active') {
      restart()
    } else {
      owed.current = true
    }
  }, [restart])

  const { inView } = args
  useEffect(() => {
    const settle = (): void => {
      if (owed.current && inView && AppState.currentState === 'active') {
        restart()
      }
    }
    settle()
    const change = AppState.addEventListener('change', settle)
    return () => change.remove()
  }, [inView, restart])

  // Under another screen a page cannot paint however well it is.
  useEffect(() => {
    if (!inView || painted.current) {
      return
    }
    return setForegroundTimer(() => {
      if (!painted.current) {
        latest.current.giveUp(APP_PAGE_STALLED)
      }
    }, FIRST_PAINT_DEADLINE_MS)
  }, [documents, inView])

  return {
    onPainted: useCallback((): void => {
      painted.current = true
      failedOnce.current = false
      losses.current = 0
    }, []),
    /** The page's own code threw. Painting does not forgive it: it may draw and throw again for ever. */
    onFault: useCallback(
      (message: string): void => {
        const now = Date.now()
        const before = lastFaultAt.current
        lastFaultAt.current = now
        if (before !== null && now - before < FAULT_MEMORY_MS) {
          latest.current.giveUp(`page-fault: ${message}`)
        } else {
          restart()
        }
      },
      [restart]
    ),
    onLoadFailed: useCallback(
      (reason: MobileWebShellFailureReason, reclaimed: boolean): void => {
        if (reclaimed) {
          losses.current += 1
          if (losses.current > MAX_UNPAINTED_LOSSES) {
            latest.current.giveUp(reason)
          } else {
            restartInView()
          }
          return
        }
        if (failedOnce.current) {
          latest.current.giveUp(reason)
          return
        }
        failedOnce.current = true
        restartInView()
      },
      [restartInView]
    )
  }
}
