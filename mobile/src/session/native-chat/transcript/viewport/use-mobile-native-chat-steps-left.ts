import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  mobileNativeChatRowOnScreen,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import type { ResolveRowDisclosure } from './mobile-native-chat-row-heights'

/** Folds the steps a turn's end left open under the reader, once none of them is on screen. */
export function useMobileNativeChatStepsLeft(
  onStepsLeft: (() => void) | undefined,
  list: {
    latest: RefObject<{
      rows: readonly NativeChatMessage[]
      indexOf: ReadonlyMap<string, number>
      resolveRow?: ResolveRowDisclosure
      /** False while the rows from before a scroll still show, which do not know the turn ended. */
      drawsLive: boolean
    }>
    rowBox: () => ReturnType<MobileNativeChatScrollNode['querySelector']>
    resting: () => boolean
    /** Another motion owns the scroll. */
    busy: () => boolean
  }
): (scroller: MobileNativeChatScrollNode) => void {
  const { latest, rowBox, resting, busy } = list
  const leave = useRef(onStepsLeft)
  useLayoutEffect(() => {
    leave.current = onStepsLeft
  })
  return useCallback(
    (scroller) => {
      if (!leave.current || !latest.current.drawsLive || !resting() || busy()) {
        return
      }
      const { indexOf, rows, resolveRow } = latest.current
      const reading = mobileNativeChatRowOnScreen(scroller, rowBox(), (key) => {
        const at = indexOf.get(key)
        return at !== undefined && resolveRow?.(at, rows[at]!)?.keptOpen === true
      })
      if (!reading) {
        leave.current()
      }
    },
    [busy, latest, resting, rowBox]
  )
}
