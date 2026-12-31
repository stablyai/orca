import { createContext, useCallback, useContext, useEffect, useRef } from 'react'
import type { HostInstance } from 'react-native'
import { RouteBackActiveContext, useRouteShown } from '../../navigation/route-shown'
import { useBackClaim } from '../../navigation/use-back-claim'

type ClaimBack = (back: () => void) => () => void

type BottomDrawerModalHostScope = {
  /** False only while a self-showing host is down; its drawers render nothing until it is up. */
  shown: boolean
  /** Keeps a self-showing host up; null when the caller owns `visible`. */
  hold: (() => () => void) | null
  claimBack: ClaimBack
}

export const BottomDrawerModalHostContext = createContext<BottomDrawerModalHostScope | null>(null)

// Inside shared BottomDrawerModalHost, skip per-drawer native Modal; host owns the sole window.
export function useBottomDrawerModalHost(): BottomDrawerModalHostScope | null {
  return useContext(BottomDrawerModalHostContext)
}

/** Who takes Back, newest first. */
export function useBackClaims(): {
  claimBack: ClaimBack
  newestBack: () => (() => void) | undefined
} {
  const claims = useRef<(() => void)[]>([])
  const claimBack = useCallback<ClaimBack>((back) => {
    const claim = () => back()
    claims.current.push(claim)
    return () => {
      claims.current = claims.current.filter((entry) => entry !== claim)
    }
  }, [])
  return { claimBack, newestBack: useCallback(() => claims.current.at(-1), []) }
}

function useClaimBack(claimBack: ClaimBack | null | undefined, back: (() => void) | null): void {
  const latest = useRef(back)
  useEffect(() => {
    latest.current = back
  })
  const claimed = back !== null
  useEffect(() => {
    if (!claimBack || !claimed) {
      return
    }
    return claimBack(() => latest.current?.())
  }, [claimBack, claimed])
}

/** Back on the host's Modal reaches the host, not BackHandler; the newest claim takes it. */
export function useBottomDrawerModalHostBackClaim(dismiss: (() => void) | null): void {
  useClaimBack(useContext(BottomDrawerModalHostContext)?.claimBack, dismiss)
}

/** Null outside a drawer, where a page's screen has Back. */
export const DrawerPageBackContext = createContext<ClaimBack | null>(null)

/** The system's Back does what a drawer page's own Back does, before it closes the drawer. */
export function useDrawerPageBack(back: (() => void) | null): void {
  const shown = useRouteShown()
  const inFront = useContext(RouteBackActiveContext)
  useClaimBack(useContext(DrawerPageBackContext), shown && inFront ? back : null)
}

/** A drawer's Back: its newest page's own, else `dismiss`. A page asks the drawer instead of claiming beside
 *  it, so it still goes first in a native Modal and once a sheet that stood over this one has gone. */
export function useDrawerBack(inFront: boolean, dismiss: () => void) {
  const { claimBack, newestBack } = useBackClaims()
  const goBack = () => (newestBack() ?? dismiss)()
  useBackClaim(
    inFront
      ? () => {
          goBack()
          return true
        }
      : null
  )
  useBottomDrawerModalHostBackClaim(inFront ? goBack : null)
  return { claimPageBack: claimBack, goBack }
}

/** True inside a drawer's content, which sits in a native Modal above any route a row would push. */
export const InsideBottomDrawerContext = createContext(false)

/** As a drawer opens: scrolls a row that starts out of view to the middle, e.g. a picker's chosen one.
 *  `header` is one pinned over the content. Null scrolls back to the top. */
export const RevealInDrawerContext = createContext<
  (row: HostInstance | null, header?: HostInstance | null) => void
>(() => {})
