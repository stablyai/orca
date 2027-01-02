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
const SCROLL_HOLD_REST_MS = 300

type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget

export function useMobileNativeChatScrollHold<RenderItem, ResolveRow, Footer>(args: {
  liveSnap: MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer>
  scroller: () => Scroller | null
  isFollowing: () => boolean
  readerScrolledAt: RefObject<number>
  redraw: () => void
  onSettled: (s: Scroller) => void
  onDispose: () => void
}): {
  heldRef: RefObject<MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer> | null>
  held: MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer> | null
  touching: RefObject<boolean>
  growth: MobileNativeChatGrowthHold
  resting: () => boolean
  hold: () => void
  unhold: () => void
} {
  const { liveSnap, scroller, isFollowing, readerScrolledAt, redraw, onSettled, onDispose } = args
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

  const sameView = (held: typeof liveSnap) =>
    held.layoutKey === liveSnap.layoutKey && held.rowKeys.scope === liveSnap.rowKeys.scope

  useLayoutEffect(() => {
    live.current = liveSnap
    if (heldRef.current && !sameView(heldRef.current)) {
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
      touching.current = true
      hold()
    }
    const up = () => {
      touching.current = false
      if (heldRef.current) {
        clearTimeout(settleTimer.current)
        // iOS still reads the lift: rows released under it would stretch the words a long press just selected.
        if (globalThis.document?.getSelection?.()?.isCollapsed === false) {
          settleTimer.current = setTimeout(() => settle.current(), SCROLL_HOLD_REST_MS)
        } else {
          settle.current()
        }
      }
    }
    const contact = connectMobileNativeChatScrollContact(s, down, up, { capture: true })
    return () => {
      contact.dispose()
      touching.current = false
    }
  }, [scroller, hold])

  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  const held = heldRef.current && sameView(heldRef.current) ? heldRef.current : null
  return { heldRef, held, touching, growth, resting, hold, unhold }
}
