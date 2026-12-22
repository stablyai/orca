import { useEffect, useRef } from 'react'
import { BackHandler } from 'react-native'
import type { PageBackHold } from '../mobile-web-shell/bridge/page-lifecycle/page-back-consumers'
import { useRouteShown } from './route-shown'

// True consumes, false falls through; null claims nothing.
export type BackClaim = (() => boolean) | null

// Hold native Back registration across fresh handler closures; the web sibling claims shell Back because RN Web’s BackHandler is inert.
export function useBackClaim(claim: BackClaim, placement: PageBackHold['placement'] = 'top'): void {
  // A covered screen (a level sliding away) passes Back to the one in front, as the page's claims do.
  const shown = useRouteShown()
  const latest = useRef(shown ? claim : null)
  // Update on commit before registering so replayed/discarded renders cannot replace the active handler.
  useEffect(() => {
    latest.current = shown ? claim : null
  })
  // Register a pop at mount so a sheet opened before its async target arrives still handles Back first.
  const claimed = claim !== null || placement === 'default-pop'

  useEffect(() => {
    if (!claimed) {
      return
    }
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => latest.current?.() ?? false
    )
    return () => subscription.remove()
  }, [claimed])
}
