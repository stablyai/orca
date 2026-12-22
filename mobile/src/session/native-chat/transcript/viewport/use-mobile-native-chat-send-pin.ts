import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatScrollEventTarget } from './mobile-native-chat-scroll-gesture'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import {
  createMobileNativeChatSendPin,
  type MobileNativeChatSendPin
} from './mobile-native-chat-send-pin'
import { drawnStateFor } from './mobile-native-chat-windowing'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'

type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
type Committed = {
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
    latest: RefObject<Committed>
    write: (s: MobileNativeChatScrollNode, to: number) => void
    resting: () => boolean
    notePlace: (s: Scroller) => void
    setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  },
  tail: { pinnedTurn?: () => boolean; onSendPinned?: () => void }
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
      onPinned: () => deps.current.onSendPinned?.(),
      onSettled: (s) => deps.current.notePlace(s),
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
    // A tap may not scroll, so save where the glide stopped or the next layout restores the old place.
    const stop = () => {
      if (pin.interrupt()) {
        deps.current.notePlace(s)
      }
    }
    INPUT.forEach((type) => s.addEventListener(type, stop, { passive: true }))
    return () => {
      INPUT.forEach((type) => s.removeEventListener(type, stop))
    }
  }, [pin, scroller])
  useEffect(() => () => pin.dispose(), [pin])
  return pin
}
