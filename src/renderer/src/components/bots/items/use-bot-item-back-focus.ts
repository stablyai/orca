// Back from an item: its pane goes, and with it the focus. The row Back returns to takes focus as it mounts
// or draws; until one does, or when no row can (every row filtered out or gone), the list's scroller holds it,
// so keys still reach the panel rather than the page.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { BotItemGroupId } from '../../../../../shared/bots/bot-item-groups'

export type BotItemBackState = {
  shown: Partial<Record<BotItemGroupId, number>>
  show: (id: BotItemGroupId, count: number) => void
  rememberScroll: () => void
}

/** Keyboard paging should land on the first new row, even when the footer disappears. */
export function useBotItemMoreFocus(
  section: RefObject<HTMLElement | null>,
  listed: number
): (button: HTMLButtonElement | null) => void {
  const pending = useRef<{ button: HTMLButtonElement; index: number } | null>(null)
  useLayoutEffect(() => {
    const page = pending.current
    if (!page || listed <= page.index) {
      return
    }
    pending.current = null
    // Windowed rows finish drawing after the list measures its new height.
    queueMicrotask(() => {
      if (document.activeElement !== (page.button.isConnected ? page.button : document.body)) {
        return
      }
      const row = section.current?.querySelector<HTMLElement>(
        `[data-bot-item-index="${page.index}"]`
      )
      row?.querySelector<HTMLElement>('[data-bot-item-open]')?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
    })
  }, [listed, section])
  return (button) => {
    pending.current = button?.matches(':focus-visible') ? { button, index: listed } : null
  }
}

export function useBotItemBackFocus(
  paneShown: boolean,
  scroller: RefObject<HTMLElement | null>
): BotItemBackState {
  const wasShown = useRef(paneShown)
  const savedScroll = useRef<number | null>(null)
  const [shown, setShown] = useState<BotItemBackState['shown']>({})
  useLayoutEffect(() => {
    const left = wasShown.current && !paneShown
    wasShown.current = paneShown
    const list = scroller.current
    if (!left || !list) {
      return
    }
    const active = document.activeElement
    if (savedScroll.current !== null) {
      list.scrollTo({ top: savedScroll.current, behavior: 'instant' })
      savedScroll.current = null
      // After a step or a reorder, the row Back focused may have moved outside the old viewport.
      if (active && list.contains(active)) {
        active.closest('[data-bot-item], [data-bot-item-row]')?.scrollIntoView({ block: 'nearest' })
      }
    }
    if (active === null || active === document.body) {
      list.focus({ preventScroll: true })
    }
  }, [paneShown, scroller])
  return {
    shown,
    show: (id, count) => setShown((current) => ({ ...current, [id]: count })),
    rememberScroll: () => {
      savedScroll.current = scroller.current?.scrollTop ?? null
    }
  }
}
