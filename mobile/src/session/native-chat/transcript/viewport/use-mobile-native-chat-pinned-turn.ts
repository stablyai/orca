import { useEffect, useState } from 'react'

export type MobileNativeChatPinnedTurn = {
  /** A sent row is pinned and its turn has not settled. */
  active: () => boolean
  pin: () => void
  clear: () => void
  /** Ends the pin as its turn settling does. */
  release: () => void
  /** The latest distance from the end, read when the turn settles, and whether the reader moved there. */
  sawEnd: (fromEnd: number, byReader: boolean) => void
}

/** A sent message no turn answers by then (a command, a dropped send) stops holding the view. */
const TURN_START_MS = 30_000

// Until the pinned turn settles, reaching the end by hand must not start following; after it, a reader still at the end follows again.
export function useMobileNativeChatPinnedTurn(
  turnLive: boolean,
  /** The newest turn, once it has ended: one can come and go while the link is away. Undefined before the chat is read. */
  endedTurn: string | null | undefined,
  follow: () => void
): MobileNativeChatPinnedTurn {
  const [state] = useState(() => {
    const s: {
      pinned: { sawLive: boolean; after: string | null | undefined } | null
      readerMoved: boolean
      /** The turn settled past the view, by no doing of the reader's: its steps fold a moment later. */
      awaitsEnd: boolean
      fromEnd: number
      live: boolean
      ended: string | null | undefined
      follow: () => void
      timer: ReturnType<typeof setTimeout> | null
    } = {
      pinned: null,
      readerMoved: false,
      awaitsEnd: false,
      fromEnd: 0,
      live: turnLive,
      ended: endedTurn,
      follow,
      timer: null
    }
    const clear = (): void => {
      s.pinned = null
      s.awaitsEnd = false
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
      } else {
        s.awaitsEnd = !s.readerMoved
      }
    }
    const turn: MobileNativeChatPinnedTurn = {
      active: () => s.pinned !== null,
      pin: () => {
        clear()
        const pinned = { sawLive: s.live, after: s.ended }
        s.pinned = pinned
        s.readerMoved = false
        s.timer = setTimeout(() => {
          s.timer = null
          if (s.pinned === pinned && !pinned.sawLive) {
            release()
          }
        }, TURN_START_MS)
      },
      clear,
      release,
      sawEnd: (fromEnd, byReader) => {
        s.fromEnd = fromEnd
        if (byReader) {
          s.readerMoved = true
          s.awaitsEnd = false
        } else if (s.awaitsEnd && fromEnd <= 1) {
          s.awaitsEnd = false
          s.follow()
        }
      }
    }
    return { s, turn }
  })
  useEffect(() => {
    const { s, turn } = state
    s.live = turnLive
    s.ended = endedTurn
    s.follow = follow
    if (!s.pinned) {
      return
    }
    if (s.pinned.after === undefined) {
      s.pinned.after = endedTurn
    }
    if (turnLive) {
      s.pinned.sawLive = true
    } else if (s.pinned.sawLive || (endedTurn && endedTurn !== s.pinned.after)) {
      turn.release()
    }
  }, [turnLive, endedTurn, follow, state])
  useEffect(() => state.turn.clear, [state])
  return state.turn
}
