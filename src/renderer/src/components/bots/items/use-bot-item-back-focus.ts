// Back from an item: its pane goes, and with it the focus. The row Back returns to takes focus as it mounts
// or draws; until one does, or when no row can (every row filtered out or gone), the list's scroller holds it,
// so keys still reach the panel rather than the page.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { BotItemGroupId } from '../../../../../shared/bots/bot-item-groups'
import { focusBotItemRow } from './bot-item-row-tab-stops'

export type BotItemBackState = {
  shown: Partial<Record<BotItemGroupId, number>>
  show: (id: BotItemGroupId, count: number) => void
  rememberScroll: () => void
}

export type BotItemPageFocus = {
  index: number
  takeFocus: () => boolean
}

/** Keyboard paging should land on the first new row, even when the footer disappears. */
export function useBotItemMoreFocus(
  listed: number,
  open: boolean
): {
  pageFocus: BotItemPageFocus | null
  focusMore: (button: HTMLButtonElement | null) => void
} {
  const [pageFocus, setPageFocus] = useState<BotItemPageFocus | null>(null)
  // The group can also fold in another panel while a page is still loading.
  if (!open && pageFocus) {
    setPageFocus(null)
  }
  const focusMore = (button: HTMLButtonElement | null): void => {
    if (!button?.matches(':focus-visible')) {
      setPageFocus(null)
      return
    }
    setPageFocus({
      index: listed,
      takeFocus: () => {
        setPageFocus(null)
        return document.activeElement === (button.isConnected ? button : document.body)
      }
    })
  }
  return { pageFocus, focusMore }
}

export function useBotItemPageRef(
  page: BotItemPageFocus | null,
  rowsTakeFocus: boolean
): (node: HTMLElement | null) => void {
  return useCallback(
    (node: HTMLElement | null) => {
      if (node && page?.takeFocus()) {
        focusBotItemRow(node, undefined, rowsTakeFocus, true)
        node.scrollIntoView({ block: 'nearest' })
      }
    },
    [page, rowsTakeFocus]
  )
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
