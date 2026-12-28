import { useEffect } from 'react'
import { hostOs } from '../platform/host-os'
import { askApp } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'

let holders = 0
const tell = (on: boolean): void => {
  void askApp({ action: 'back-from-edge-only', on }).catch(() => {})
}

/** iOS goes back from a rightward drag anywhere on a page; while this is mounted, only from the edge. */
export function useBackFromEdgeOnly(): void {
  useEffect(() => {
    if (hostOs() !== 'ios' || readPageComputers() === null) {
      return
    }
    holders += 1
    if (holders === 1) {
      tell(true)
    }
    return () => {
      holders -= 1
      if (holders === 0) {
        tell(false)
      }
    }
  }, [])
}
