import { useState } from 'react'
import { useSharedValue, type SharedValue } from 'react-native-reanimated'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import type { MobileSessionTabSummary } from '../tabs/mobile-session-tab-rows'

/** The tab uncovered beside the page: before it (-1) or after it (1). */
type SessionPeek = { place: -1 | 1; row: MobileSessionTabSummary }

export type SessionPageMotion = {
  /** How far the page is from its place, in points; the top bar's title moves by the same share of its own width. */
  readonly offset: SharedValue<number>
  readonly width: SharedValue<number>
  readonly getPeek: () => SessionPeek | null
  readonly setPeek: (peek: SessionPeek | null) => void
  readonly subscribePeek: (listener: () => void) => () => void
  /** The tab a swipe has just let go to, until it shows. */
  readonly arriving: {
    current: { row: MobileSessionTabSummary; shift: number; velocity: number } | null
  }
}

/** What the top bar's swipe and the page under it share, so both move as one. */
export function useSessionPageMotion(): SessionPageMotion {
  const offset = useSharedValue(0)
  const width = useSharedValue(0)
  const [motion] = useState((): SessionPageMotion => {
    let peek: SessionPeek | null = null
    const listeners = createListenerSet()
    return {
      offset,
      width,
      getPeek: () => peek,
      setPeek: (next) => {
        if (next?.place !== peek?.place || next?.row.tab.id !== peek?.row.tab.id) {
          peek = next
          listeners.notify()
        }
      },
      subscribePeek: listeners.subscribe,
      arriving: { current: null }
    }
  })
  return motion
}
