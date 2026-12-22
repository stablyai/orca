import { useEffect, useState } from 'react'

export type MobileNativeChatPinnedTurn = {
  /** A sent row is pinned and its turn has not settled. */
  active: () => boolean
  /** Identifies the pin held now, so a send can tell its own from an earlier one. */
  current: () => object | null
  pin: () => void
  clear: () => void
  /** Ends the pin as its turn settling does. */
  release: () => void
  /** The reader's latest distance from the end, read when the turn settles. */
  sawEnd: (fromEnd: number) => void
}

/** A sent message no turn answers by then (a command, a dropped send) stops holding the view. */
const TURN_START_MS = 30_000

// Until the pinned turn settles, reaching the end by hand must not start following; after it, a reader still at the end follows again.
export function useMobileNativeChatPinnedTurn(
  turnLive: boolean,
  follow: () => void
): MobileNativeChatPinnedTurn {
  const [state] = useState(() => {
    const s: {
      pinned: { sawLive: boolean } | null
      fromEnd: number
      live: boolean
      follow: () => void
      timer: ReturnType<typeof setTimeout> | null
    } = { pinned: null, fromEnd: 0, live: turnLive, follow, timer: null }
    const clear = (): void => {
      s.pinned = null
      if (s.timer !== null) {
        clearTimeout(s.timer)
        s.timer = null
      }
    }
    const release = (): void => {
      if (!s.pinned) {
        return
      }
      clear()
      if (s.fromEnd <= 1) {
        s.follow()
      }
    }
    const turn: MobileNativeChatPinnedTurn = {
      active: () => s.pinned !== null,
      current: () => s.pinned,
      pin: () => {
        clear()
        const pinned = { sawLive: s.live }
        s.pinned = pinned
        s.timer = setTimeout(() => {
          s.timer = null
          if (s.pinned === pinned && !pinned.sawLive) {
            release()
          }
        }, TURN_START_MS)
      },
      clear,
      release,
      sawEnd: (fromEnd) => {
        s.fromEnd = fromEnd
      }
    }
    return { s, turn }
  })
  useEffect(() => {
    const { s, turn } = state
    s.live = turnLive
    s.follow = follow
    if (!s.pinned) {
      return
    }
    if (turnLive) {
      s.pinned.sawLive = true
    } else if (s.pinned.sawLive) {
      turn.release()
    }
  }, [turnLive, follow, state])
  useEffect(() => state.turn.clear, [state])
  return state.turn
}
