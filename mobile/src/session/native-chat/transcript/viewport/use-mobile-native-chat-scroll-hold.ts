import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  createMobileNativeChatGrowthHold,
  sameMobileNativeChatHeldSnap,
  type MobileNativeChatGrowthHold,
  type MobileNativeChatHeldSnap
} from './mobile-native-chat-growth-hold'
import {
  connectMobileNativeChatScrollContact,
  type MobileNativeChatScrollEventTarget
} from './mobile-native-chat-scroll-gesture'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'

// Wait for scroll and touch rest before corrections so iOS momentum is not interrupted.
export const SCROLL_HOLD_REST_MS = 300

type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget

export function useMobileNativeChatScrollHold<RenderItem, ResolveRow, Footer>(args: {
  liveSnap: MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer>
  layoutKey: string
  scroller: () => Scroller | null
  isFollowing: () => boolean
  readerScrolledAt: RefObject<number>
  redraw: () => void
  onSettled: (s: Scroller) => void
  onDispose: () => void
  onContactStart?: () => void
}): {
  heldRef: RefObject<MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer> | null>
  held: MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer> | null
  touching: RefObject<boolean>
  growth: MobileNativeChatGrowthHold
  resting: () => boolean
  hold: () => void
  unhold: () => void
} {
  const {
    liveSnap,
    layoutKey,
    scroller,
    isFollowing,
    readerScrolledAt,
    redraw,
    onSettled,
    onDispose,
    onContactStart
  } = args
  const live = useRef(liveSnap)
  const heldRef = useRef<MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer> | null>(null)
  const touching = useRef(false)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const settle = useRef(() => {})
  const [growth] = useState(createMobileNativeChatGrowthHold)

  const resting = useCallback(
    () => !touching.current && Date.now() - readerScrolledAt.current >= SCROLL_HOLD_REST_MS,
    [readerScrolledAt]
  )

  const unhold = useCallback(() => {
    const was = heldRef.current
    if (was) {
      heldRef.current = null
      growth.set(false)
      clearTimeout(settleTimer.current)
      if (!sameMobileNativeChatHeldSnap(was, live.current)) {
        redraw()
      }
    }
  }, [growth, redraw])

  const hold = useCallback(() => {
    if (touching.current || !isFollowing()) {
      heldRef.current ??= live.current
      growth.set(true)
      clearTimeout(settleTimer.current)
      settleTimer.current = setTimeout(() => settle.current(), SCROLL_HOLD_REST_MS)
    }
  }, [growth, isFollowing])

  useLayoutEffect(() => {
    live.current = liveSnap
    if (heldRef.current && heldRef.current.layoutKey !== layoutKey) {
      heldRef.current = live.current
    }
    settle.current = () => {
      if (resting() || (!touching.current && isFollowing())) {
        unhold()
        const s = scroller()
        if (s) {
          onSettled(s)
        }
      } else {
        settleTimer.current = setTimeout(() => settle.current(), SCROLL_HOLD_REST_MS)
      }
    }
  })

  // A hidden chat keeps its hold but loses the timer and touch listeners; settle it again when the chat shows.
  useEffect(() => {
    if (heldRef.current) {
      settle.current()
    }
    return () => {
      clearTimeout(settleTimer.current)
      onDispose()
      touching.current = false
    }
  }, [onDispose])

  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    const down = () => {
      onContactStart?.()
      touching.current = true
      hold()
    }
    const up = () => {
      touching.current = false
      if (heldRef.current) {
        clearTimeout(settleTimer.current)
        settle.current()
      }
    }
    const contact = connectMobileNativeChatScrollContact(s, down, up, { capture: true })
    return () => {
      contact.dispose()
      touching.current = false
    }
  }, [scroller, hold, onContactStart])

  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  const held = heldRef.current?.layoutKey === layoutKey ? heldRef.current : null
  return { heldRef, held, touching, growth, resting, hold, unhold }
}
