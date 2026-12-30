import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NATIVE_CHAT_ROW_GAP_PX } from '../virtualization/native-chat-row-height-estimate'
import type { NativeChatCatchUp } from './native-chat-catch-up'

type Slots = readonly NativeChatTranscriptSlot[]
type LeftPage<Page> = { page: Page; key: string; height: number }
type Committed<Page> = { full: LeftPage<Page> | null }

function commitLeftPage<Page>(left: Committed<Page>, full: LeftPage<Page> | null): void {
  left.full = full
}

const HOLD_CAP_MS = 1000
/** The reader acting in the chat, message box included; scrolling and selecting also set `reading`. */
const READER_EVENTS = ['click', 'wheel', 'touchmove', 'keydown', 'beforeinput']

function fillsViewport(slots: Slots, height: number, gap: number): boolean {
  let room = height
  for (let index = slots.length - 1; index >= 0 && room > 0; index -= 1) {
    room -= slots[index]!.estimatedHeight + gap
  }
  return room <= 0
}

/** Keeps drawing the full page a reader came back to until the newest rows, with older ones above them,
 *  fill the viewport too: the page changes once and never turns half empty. The session is never held. */
export function useNativeChatHeldPage<Page extends { slots: Slots }>(
  live: Page,
  reader: { isVisible: boolean; hasMore: boolean; awaitingInput: unknown; reading: boolean },
  wait: { catchUp: NativeChatCatchUp; readCurrent: boolean | undefined; paging: boolean },
  {
    scrollRef,
    spacingScale,
    key
  }: { scrollRef: React.RefObject<HTMLElement | null>; spacingScale: number; key: string }
) {
  // Read by the render that lands the newest rows, so it is committed, never state.
  const left = useMemo<Committed<Page>>(() => ({ full: null }), [])
  const [held, setHeld] = useState<LeftPage<Page> | null>(null)
  const candidate = held ?? left.full
  const holding =
    candidate?.key === key &&
    reader.isVisible &&
    reader.hasMore &&
    reader.awaitingInput === null &&
    !reader.reading &&
    wait.catchUp === null &&
    !fillsViewport(live.slots, candidate.height, NATIVE_CHAT_ROW_GAP_PX * spacingScale)
  if (holding && held === null) {
    setHeld(candidate)
  }
  const end = useCallback(() => setHeld(null), [])
  useLayoutEffect(() => {
    const root = scrollRef.current
    const isFull = wait.catchUp !== null && root && root.scrollHeight > root.clientHeight
    commitLeftPage(left, isFull ? { page: live, key, height: root.clientHeight } : null)
    // Once over, it stays over, whatever loads next.
    if (held !== null && !holding) {
      end()
    }
  })
  useEffect(() => {
    const chat = scrollRef.current?.closest('[data-native-chat-root]')
    if (!holding || !chat) {
      return
    }
    const timer = setTimeout(end, HOLD_CAP_MS)
    // After the event's own handlers, so a press still reaches the row it was made on.
    const onReader = (): void => void setTimeout(end)
    READER_EVENTS.forEach((event) =>
      chat.addEventListener(event, onReader, { passive: true, capture: true })
    )
    return () => {
      clearTimeout(timer)
      READER_EVENTS.forEach((event) => chat.removeEventListener(event, onReader, true))
    }
  }, [holding, end, scrollRef])
  // To the reader it is one wait, for the newest messages.
  return holding
    ? {
        page: candidate.page,
        endHold: end,
        catchUp: 'waiting' as const,
        readCurrent: false,
        paging: false
      }
    : { page: live, endHold: null, ...wait }
}
