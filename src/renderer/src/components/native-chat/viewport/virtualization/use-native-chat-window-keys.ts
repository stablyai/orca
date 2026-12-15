import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { nativeChatSlotKey } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { ScrollGeometry } from '../scroll/native-chat-autoscroll'
import { hasUnseenScrollWrite } from './use-native-chat-scroll-margin'

export function useNativeChatWindowKeys(slots: readonly NativeChatTranscriptSlot[]) {
  // Keep offsets through content-only growth. Scroll and range renders reuse the encoded keys.
  const keySlots = stageBesideStreamedText(slots)
  const encoded = useMemo(() => JSON.stringify(keySlots.map(nativeChatSlotKey)), [keySlots])
  const itemKeys: string[] = useMemo(() => JSON.parse(encoded), [encoded])
  const getItemKey = useCallback((index: number) => itemKeys[index] ?? index, [itemKeys])
  const firstKey = itemKeys[0]
  const committedFirstKey = useRef(firstKey)
  useLayoutEffect(() => {
    committedFirstKey.current = firstKey
  }, [firstKey])

  function hasPendingScrollWrite(
    virtualizer: Virtualizer<HTMLDivElement, Element>,
    scroller: ScrollGeometry | null
  ): boolean {
    const offset = virtualizer.scrollOffset ?? 0
    if (!hasUnseenScrollWrite(offset, scroller)) {
      return false
    }
    // On prepend the virtualizer advances its offset before React measures rows and the DOM catches up.
    const previous = committedFirstKey.current
    if (previous === undefined || previous === firstKey) {
      return true
    }
    const oldHead = virtualizer.measurementsCache[itemKeys.indexOf(previous)]
    const head = virtualizer.measurementsCache[0]
    if (!oldHead || !head) {
      return true
    }
    return hasUnseenScrollWrite(offset - (oldHead.start - head.start), scroller)
  }
  return { keySlots, itemKeys, getItemKey, hasPendingScrollWrite }
}
