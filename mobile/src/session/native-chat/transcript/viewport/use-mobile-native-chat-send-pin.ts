import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import { KEYBOARD_RIDE_FIT } from '../../../../components/motion/keyboard-ride-laid'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { MobileNativeChatScrollEventTarget } from './mobile-native-chat-scroll-gesture'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import {
  createMobileNativeChatSendPin,
  type MobileNativeChatSendPin
} from './mobile-native-chat-send-pin'
import { drawnStateFor } from './mobile-native-chat-windowing'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'
import { AT_TAIL_SLOP } from './use-mobile-native-chat-tail-follow'

type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
export type MobileNativeChatCommittedWindow = {
  rows: readonly NativeChatMessage[]
  keys: readonly string[]
  first: number
  last: number
  n: number
  rowKeys: { scope: string; current: (key: string) => string | undefined }
}

const INPUT = ['touchstart', 'wheel', 'pointerdown'] as const

/** The page list's send pin, fed the list's latest commit and stopped by any reader input. */
export function useMobileNativeChatSendPin(
  list: {
    rowBox: () => unknown
    scroller: () => Scroller | null
    latest: RefObject<MobileNativeChatCommittedWindow>
    write: (s: MobileNativeChatScrollNode, to: number) => void
    resting: () => boolean
    notePlace: (s: Scroller) => void
    forgetPlace: () => void
    setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  },
  tail: {
    pinnedTurn?: () => boolean
    onSendPinned?: () => void
    onSentRowGone?: (fromEnd: number) => void
    onEndDistance: (fromEnd: number, byReader: boolean) => void
  }
): MobileNativeChatSendPin<Scroller> {
  const args = { ...list, ...tail }
  const deps = useRef(args)
  useLayoutEffect(() => {
    deps.current = args
  })
  const [pin] = useState(() =>
    createMobileNativeChatSendPin<Scroller>({
      rowBox: () => {
        const box = deps.current.rowBox()
        return typeof HTMLElement !== 'undefined' && box instanceof HTMLElement ? box : null
      },
      scroller: () => deps.current.scroller(),
      latest: () => deps.current.latest.current,
      write: (s, to) => deps.current.write(s, to),
      resting: () => deps.current.resting(),
      turnLive: () => deps.current.pinnedTurn?.() ?? false,
      onPinned: () => {
        // Pinning takes ownership of this chat's position so a deferred initial restore cannot jump to the end.
        deps.current.forgetPlace()
        deps.current.onSendPinned?.()
      },
      onSettled: (s) => deps.current.notePlace(s),
      onGone: (fromEnd) => deps.current.onSentRowGone?.(fromEnd),
      anchorWindow: () => {
        const { rowKeys, keys, first, n } = deps.current.latest.current
        deps.current.setDrawn(drawnStateFor(rowKeys.scope, keys, first, n))
      }
    })
  )
  const { scroller } = args
  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    // A tap may not scroll, so reconcile follow state and place where the glide stopped.
    const stop = () => {
      const stopped = pin.interrupt()
      if (!stopped) {
        return
      }
      if (stopped === 'end') {
        const fromEnd = Math.max(0, -s.scrollTop)
        if (fromEnd <= AT_TAIL_SLOP) {
          // Inside tail slop the jump button stays hidden, so finish landing at the end to keep following.
          deps.current.write(s, 0)
          deps.current.onEndDistance(0, true)
        } else {
          deps.current.onEndDistance(fromEnd, true)
        }
      }
      deps.current.notePlace(s)
    }
    const fit = () => pin.fitRoom(s)
    INPUT.forEach((type) => s.addEventListener(type, stop, { passive: true }))
    s.addEventListener(KEYBOARD_RIDE_FIT, fit)
    return () => {
      INPUT.forEach((type) => s.removeEventListener(type, stop))
      s.removeEventListener(KEYBOARD_RIDE_FIT, fit)
    }
  }, [pin, scroller])
  useEffect(() => () => pin.dispose(), [pin])
  return pin
}
