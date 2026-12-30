import { createContext, useContext, useEffect, useRef } from 'react'
import type { HostInstance } from 'react-native'

type BottomDrawerModalHostScope = {
  /** False only while a self-showing host is down; its drawers render nothing until it is up. */
  shown: boolean
  /** Keeps a self-showing host up; null when the caller owns `visible`. */
  hold: (() => () => void) | null
  claimBack: (dismiss: () => void) => () => void
}

export const BottomDrawerModalHostContext = createContext<BottomDrawerModalHostScope | null>(null)

// Inside shared BottomDrawerModalHost, skip per-drawer native Modal; host owns the sole window.
export function useBottomDrawerModalHost(): BottomDrawerModalHostScope | null {
  return useContext(BottomDrawerModalHostContext)
}

/** Back on the host's Modal reaches the host, not BackHandler; the newest claim takes it. */
export function useBottomDrawerModalHostBackClaim(dismiss: (() => void) | null): void {
  const claimBack = useContext(BottomDrawerModalHostContext)?.claimBack
  const latest = useRef(dismiss)
  useEffect(() => {
    latest.current = dismiss
  })
  const claimed = dismiss !== null
  useEffect(() => {
    if (!claimBack || !claimed) {
      return
    }
    return claimBack(() => latest.current?.())
  }, [claimBack, claimed])
}

/** True inside a drawer's content, which sits in a native Modal above any route a row would push. */
export const InsideBottomDrawerContext = createContext(false)

/** As a drawer opens: scrolls a row that starts out of view to the middle, e.g. a picker's chosen one.
 *  `header` is one pinned over the content. Null scrolls back to the top. */
export const RevealInDrawerContext = createContext<
  (row: HostInstance | null, header?: HostInstance | null) => void
>(() => {})
