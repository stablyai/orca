import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NATIVE_CHAT_ROW_GAP_PX } from '../virtualization/native-chat-row-height-estimate'
import type { NativeChatCatchUp } from './native-chat-catch-up'

type Slots = readonly NativeChatTranscriptSlot[]
type LeftPage<Page> = { page: Page; key: string; height: number; isOver?: true }
type Committed<Page> = { full: LeftPage<Page> | null }

function commitLeftPage<Page>(left: Committed<Page>, full: LeftPage<Page> | null): void {
  left.full = full
}

const HOLD_CAP_MS = 1000
const PRESSES = ['mousedown', 'touchstart']
const RELEASES = ['mouseup', 'touchend', 'touchcancel', 'dragend', 'contextmenu', 'blur']

function fillsViewport(slots: Slots, height: number, gap: number): boolean {
  let room = height
  for (let index = slots.length - 1; index >= 0 && room > 0; index -= 1) {
    room -= slots[index]!.estimatedHeight + gap
  }
  return room <= 0
}

/** Whether the mouse or a finger is down on the list, its click included. */
function usePress(scrollRef: React.RefObject<HTMLElement | null>, listens: boolean): boolean {
  const [pressed, setPressed] = useState(false)
  useEffect(() => {
    if (!listens) {
      return
    }
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onDown = (): void => {
      clearTimeout(timer)
      setPressed(true)
    }
    // A tap's click follows its touchend as an event of its own.
    const onUp = (event?: Event & { buttons?: number; touches?: TouchList }): void => {
      const isStillDown = event?.touches?.length || (event?.type === 'mouseup' && event.buttons)
      // A field losing focus is captured here too; only the window's own blur can swallow a release.
      if (isStillDown || (event?.type === 'blur' && event.target !== window)) {
        return
      }
      timer = setTimeout(() => setPressed(false), 100)
    }
    PRESSES.forEach((type) => scrollRef.current?.addEventListener(type, onDown, options))
    RELEASES.forEach((type) => window.addEventListener(type, onUp, options))
    return () => {
      listeners.abort()
      onUp()
    }
  }, [listens, scrollRef])
  return pressed
}

/** Keeps drawing the full page a reader came back to until the newest rows, with older ones above them,
 *  fill the viewport too: the page changes once and never turns half empty. A press on the list, or text
 *  selected in it, keeps a held page until that is over. The session is never held. */
export function useNativeChatHeldPage<Page extends { slots: Slots }>(
  live: Page,
  /** What a hold needs: seen, more history to fill from, no prompt waiting, not scrolled up. */
  needs: readonly boolean[],
  selecting: boolean,
  wait: { catchUp: NativeChatCatchUp; readCurrent: boolean | undefined; paging: boolean },
  view: { scrollRef: React.RefObject<HTMLElement | null>; spacingScale: number; key: string }
) {
  const { scrollRef, spacingScale, key } = view
  // Read by the render that lands the newest rows, so it is committed, never state.
  const left = useMemo<Committed<Page>>(() => ({ full: null }), [])
  const [held, setHeld] = useState<LeftPage<Page> | null>(null)
  const inUse = usePress(scrollRef, wait.catchUp !== null || held !== null) || selecting
  const candidate = held ?? left.full
  const holding =
    candidate?.key === key &&
    wait.catchUp === null &&
    ((held !== null && inUse) ||
      (needs.every(Boolean) &&
        !candidate.isOver &&
        !fillsViewport(live.slots, candidate.height, NATIVE_CHAT_ROW_GAP_PX * spacingScale)))
  if (holding && held === null) {
    setHeld(candidate)
  }
  const endHold = useCallback(() => setHeld((page) => page && { ...page, isOver: true }), [])
  useLayoutEffect(() => {
    const root = scrollRef.current
    const isFull = wait.catchUp !== null && root && root.scrollHeight > root.clientHeight
    commitLeftPage(left, isFull ? { page: live, key, height: root.clientHeight } : null)
    if (held !== null && !holding) {
      setHeld(null)
    }
  })
  useEffect(() => {
    if (!holding) {
      return
    }
    const timer = setTimeout(endHold, HOLD_CAP_MS)
    return () => clearTimeout(timer)
  }, [holding, endHold])
  // To the reader it is one wait, for the newest messages.
  return holding
    ? {
        page: candidate.page,
        onSend: endHold,
        // Nothing more fills in behind a page that only a press or selection keeps.
        endHold: inUse ? null : endHold,
        catchUp: 'waiting' as const,
        readCurrent: false,
        paging: false
      }
    : { page: live, onSend: endHold, endHold: null, ...wait }
}
