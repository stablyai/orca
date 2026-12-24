import {
  useCallback,
  useLayoutEffect,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'
import type {
  MobileNativeChatPinScroller,
  MobileNativeChatSendPin
} from './mobile-native-chat-send-pin'
import * as chatWindow from './mobile-native-chat-windowing'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'

type WindowState = Parameters<typeof chatWindow.stepMobileNativeChatWindow>[1] & {
  rowKeys: { scope: string }
  n: number
}

export function indexMobileNativeChatWindowKeys(keys: readonly string[]): Map<string, number> {
  const index = new Map<string, number>()
  keys.forEach((key, at) => index.set(key, at))
  return index
}

export function useMobileNativeChatWindowDraw<
  S extends MobileNativeChatScrollNode & MobileNativeChatPinScroller
>({
  latest,
  rowBox,
  isFollowing,
  scrollMotion,
  resting,
  stepGate,
  redraw,
  setDrawn,
  ask,
  onSettledRef,
  sendPin,
  keepPlace
}: {
  latest: RefObject<WindowState>
  rowBox: () => ReturnType<MobileNativeChatScrollNode['querySelector']>
  isFollowing: () => boolean
  scrollMotion: RefObject<chatWindow.ScrollMotion>
  resting: () => boolean
  stepGate: ReturnType<typeof chatWindow.createWindowStepGate>
  redraw: () => void
  setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  ask: RefObject<(() => void) | undefined>
  onSettledRef: RefObject<(s: S) => void>
  sendPin: MobileNativeChatSendPin<S>
  keepPlace: (s: S, freshTail?: boolean) => boolean
}): (s: S, freshTail?: boolean, fromLayout?: boolean) => void {
  const drawAndFetch = useCallback(
    (s: S, freshTail = false, fromLayout = false) => {
      const cur = latest.current
      const box = rowBox()
      const step = chatWindow.stepMobileNativeChatWindow(
        s,
        cur,
        freshTail || isFollowing(),
        scrollMotion.current.dir,
        resting(),
        !scrollWritesStopMomentum(),
        box
      )
      if (step.nextFirst !== cur.first || step.nextLast !== cur.last) {
        if (stepGate.allow(fromLayout, redraw, step.canYield)) {
          setDrawn(
            chatWindow.drawnStateFor(cur.rowKeys.scope, cur.keys, step.nextFirst, step.nextLast)
          )
        }
      } else {
        stepGate.reset()
      }
      if (step.shouldFetchOlder) {
        ask.current?.()
      }
    },
    [ask, isFollowing, latest, redraw, resting, rowBox, scrollMotion, setDrawn, stepGate]
  )

  useLayoutEffect(() => {
    onSettledRef.current = (s: S) => {
      if (sendPin.dropRoom(s)) {
        keepPlace(s, true)
      }
      if (latest.current.last < latest.current.n) {
        drawAndFetch(s)
      }
    }
  }, [drawAndFetch, keepPlace, latest, onSettledRef, sendPin])

  return drawAndFetch
}
