import { useContext, useEffect, useRef } from 'react'
import { BackHandler } from 'react-native'
import type { PageBackHold } from '../mobile-web-shell/bridge/page-lifecycle/page-back-consumers'
import { RouteBackActiveContext, useRouteShown } from './route-shown'

// True consumes, false falls through; null claims nothing.
export type BackClaim = (() => boolean) | null

// Hold native Back registration across fresh handler closures; the web sibling claims shell Back because RN Web’s BackHandler is inert.
export function useBackClaim(claim: BackClaim, placement?: PageBackHold['placement']): void {
  // A covered screen (a level sliding away) passes Back to the one in front, as the page's claims do.
  const active = useContext(RouteBackActiveContext)
  const shown = useRouteShown() && active
  const latest = useRef(shown ? claim : null)
  // Update on commit before registering so replayed/discarded renders cannot replace the active handler.
  useEffect(() => {
    latest.current = shown ? claim : null
  })
  // The newest claim goes first, so a screen's guard keeps its place behind what opened after it.
  const claimed = claim !== null || placement === 'screen-guard'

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
