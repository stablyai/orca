import { createContext, useContext, useEffect, useRef } from 'react'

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

// RN's iOS Modal defaults to portrait on iPhone unless told otherwise.
export const BOTTOM_DRAWER_MODAL_ORIENTATIONS = [
  'portrait',
  'portrait-upside-down',
  'landscape'
] as const

// RN Fabric seeds iOS Modal Frame 0 from cached portrait RCTScreenSize(); pin Frame 0 to live window bounds.
export function resolveIosModalStyles(
  platform: string,
  width: number,
  height: number
): {
  modal: { flex: 0; width: number; height: number } | undefined
  overlay: { right: undefined; bottom: undefined; width: number; height: number } | null
} {
  if (platform !== 'ios' || width <= 0 || height <= 0) {
    return { modal: undefined, overlay: null }
  }
  return {
    modal: { flex: 0, width, height },
    overlay: { right: undefined, bottom: undefined, width, height }
  }
}
