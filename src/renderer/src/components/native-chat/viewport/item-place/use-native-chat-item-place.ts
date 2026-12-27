// Which run of the chat the reader is at. It follows scrolling frame by frame, but a run they chose
// stays current until they scroll away: near the end, a short run can't reach the reading line.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  nativeChatReadingLine,
  nextNativeChatItemRun,
  type NativeChatItemRun
} from '../../conversation/slots/native-chat-item-runs'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'

const JUMP_SETTLE_MS = 160
const LEFT_PX = 8

export type NativeChatItemPlace = {
  current: NativeChatItemRun
  previous: NativeChatItemRun | null
  next: NativeChatItemRun | null
  goTo: (run: NativeChatItemRun) => void
}

export function useNativeChatItemPlace({
  scrollRef,
  runs,
  virtualItems,
  isOpen,
  onGo
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  runs: readonly NativeChatItemRun[]
  virtualItems: NativeChatTranscriptWindow['virtualItems']
  /** Stepping passes over what is about closed items alone. */
  isOpen: (item: NativeChatItemRun['items'][number]) => boolean
  onGo: (messageId: string) => void
}): NativeChatItemPlace | null {
  const [key, setKey] = useState<string | null>(null)
  /** `offset`: where its card came to rest in the view; null until the jump settles. */
  const chosen = useRef<{ slotIndex: number; offset: number | null } | null>(null)
  const settling = useRef<number | null>(null)
  const frame = useRef<number | null>(null)

  const offsetOf = (slotIndex: number): number | null => {
    const row = virtualItems.find(({ index }) => index === slotIndex)
    return row && scrollRef.current ? row.start - scrollRef.current.scrollTop : null
  }
  const settle = useLatestHandler(() => {
    const held = chosen.current
    if (held && held.offset === null) {
      held.offset = offsetOf(held.slotIndex)
    }
  })
  const read = useLatestHandler(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    const held = chosen.current
    if (held) {
      const offset = offsetOf(held.slotIndex)
      if (held.offset === null || (offset !== null && Math.abs(offset - held.offset) <= LEFT_PX)) {
        return
      }
      chosen.current = null
    }
    const line = nativeChatReadingLine(element)
    const row = virtualItems.find(({ end }) => end > line) ?? virtualItems.at(-1)
    const run = row && runs.find(({ last }) => last >= row.index)
    if (run) {
      setKey(run.key)
    }
  })
  const schedule = useCallback(() => {
    if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        read()
      })
    }
    if (settling.current !== null) {
      window.clearTimeout(settling.current)
    }
    settling.current = window.setTimeout(settle, JUMP_SETTLE_MS)
  }, [read, settle])

  useEffect(() => {
    const element = scrollRef.current
    element?.addEventListener('scroll', schedule, { passive: true })
    return () => {
      element?.removeEventListener('scroll', schedule)
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current)
        frame.current = null
      }
      if (settling.current !== null) {
        window.clearTimeout(settling.current)
      }
    }
  }, [schedule, scrollRef])
  // Rows measured or added move the runs without a scroll.
  useLayoutEffect(schedule, [schedule, runs, virtualItems])

  const goTo = useLatestHandler((run: NativeChatItemRun) => {
    if (!run.card) {
      return
    }
    chosen.current = { slotIndex: run.card.slotIndex, offset: null }
    setKey(run.key)
    onGo(run.card.messageId)
    schedule()
  })
  const current = runs.find((run) => run.key === key) ?? runs.at(-1)
  return current
    ? {
        current,
        previous: nextNativeChatItemRun(runs, current, -1, isOpen),
        next: nextNativeChatItemRun(runs, current, 1, isOpen),
        goTo
      }
    : null
}
