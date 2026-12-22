import { useEffect, useState } from 'react'

export type MobileNativeChatPinnedTurn = {
  /** A sent row is pinned and its turn has not settled. */
  active: () => boolean
  pin: () => void
  clear: () => void
  /** The reader's latest distance from the end, read when the turn settles. */
  sawEnd: (fromEnd: number) => void
}

// Until the pinned turn settles, reaching the end by hand must not start following; after it, a reader still at the end follows again.
export function useMobileNativeChatPinnedTurn(
  turnLive: boolean,
  follow: () => void
): MobileNativeChatPinnedTurn {
  const [state] = useState(() => {
    const s: { pinned: { sawLive: boolean } | null; fromEnd: number; live: boolean } = {
      pinned: null,
      fromEnd: 0,
      live: turnLive
    }
    const turn: MobileNativeChatPinnedTurn = {
      active: () => s.pinned !== null,
      pin: () => {
        s.pinned = { sawLive: s.live }
      },
      clear: () => {
        s.pinned = null
      },
      sawEnd: (fromEnd) => {
        s.fromEnd = fromEnd
      }
    }
    return { s, turn }
  })
  useEffect(() => {
    const { s } = state
    s.live = turnLive
    if (!s.pinned) {
      return
    }
    if (turnLive) {
      s.pinned.sawLive = true
    } else if (s.pinned.sawLive) {
      s.pinned = null
      if (s.fromEnd <= 1) {
        follow()
      }
    }
  }, [turnLive, follow, state])
  return state.turn
}
