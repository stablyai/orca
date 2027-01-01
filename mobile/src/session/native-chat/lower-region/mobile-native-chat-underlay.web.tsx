import { useCallback, useLayoutEffect, useRef } from 'react'
import { StyleSheet, type ViewStyle } from 'react-native'
import { GLASS_ON } from '../../../components/glass/glass-surface'
import {
  CHAT_UNDER,
  CHAT_UNDER_EVENT,
  headerOf
} from '../../../components/nav-bar/list-under-bar.web'

// The transcript's layout box still ends at the header and the composer; only its scroller reaches on
// under both, padded by the same amounts, so the chat rests where it always did and scrolls behind glass.

const TOUCHING_PX = 1.5
const isBox = (node: unknown): node is HTMLElement => node instanceof HTMLElement

/** Where the chat is laid out. Drawn, it is elsewhere while its column slides with the keyboard. */
function laidTop(wrap: HTMLElement, column: HTMLElement): number {
  const place = column.parentElement ?? column
  const inColumn = wrap.getBoundingClientRect().top - column.getBoundingClientRect().top
  return place.getBoundingClientRect().top + inColumn
}

/** The header right above the chat, or null while a banner or another pane stands between them. */
function headerAbove(wrap: HTMLElement, top: number): HTMLElement | null {
  for (let node = wrap.parentElement; node; node = node.parentElement) {
    const bar = node.querySelector<HTMLElement>('[data-nav-bar]')
    if (bar) {
      return Math.abs(bar.getBoundingClientRect().bottom - top) < TOUCHING_PX ? bar : null
    }
  }
  return null
}

/** Boxes between the chat and its header cut off what leaves them; they let the transcript out at the top only. */
function openTop(from: HTMLElement, header: HTMLElement | null, height: number): void {
  for (let node = from.parentElement; node && !node.contains(header); node = node.parentElement) {
    if (getComputedStyle(node).overflowY !== 'visible' || node.style.clipPath !== '') {
      node.style.overflow = 'visible'
      node.style.clipPath = `inset(${-height}px 0px 0px 0px)`
    }
  }
}

const ownTopPadding = new WeakMap<HTMLElement, number>()

/** The sent-message pin and row jumps read these paddings, so both keep landing below the header. */
function reachUp(
  scroller: HTMLElement,
  holder: HTMLElement,
  header: HTMLElement | null,
  over: number
): void {
  const content = scroller.firstElementChild?.firstElementChild
  if (!isBox(content)) {
    return
  }
  const own =
    ownTopPadding.get(content) ?? (Number.parseFloat(getComputedStyle(content).paddingTop) || 0)
  ownTopPadding.set(content, own)
  if (header) {
    openTop(holder, header, over)
    // Here too, not only once the bar hears of it: until then the chat would take its taps.
    headerOf(header, scroller).boxes.at(-1)?.style.setProperty('z-index', '1')
    scroller.dataset[CHAT_UNDER] = ''
  } else {
    delete scroller.dataset[CHAT_UNDER]
  }
  holder.style.top = `${-over}px`
  content.style.paddingTop = `${own + over}px`
  scroller.style.scrollPaddingTop = `${over}px`
  scroller.dispatchEvent(new Event(CHAT_UNDER_EVENT))
}

export function useMobileNativeChatUnderlay(): {
  wrapRef: (node: unknown) => void
  holderRef: (node: unknown) => void
  holderStyle: ViewStyle | null
} {
  const wrap = useRef<HTMLElement | null>(null)
  const holder = useRef<HTMLElement | null>(null)
  const observer = useRef<ResizeObserver | null>(null)
  const fit = useCallback(() => {
    const root = wrap.current?.closest<HTMLElement>('[data-testid="native-chat-view"]')
    if (!root || !wrap.current || !holder.current) {
      return
    }
    const under = Math.max(
      0,
      Math.round(root.getBoundingClientRect().bottom - wrap.current.getBoundingClientRect().bottom)
    )
    // Set on each element: a variable on the list would restyle every message as the composer moves.
    holder.current.style.bottom = `${-under}px`
    const top = laidTop(wrap.current, root)
    const header = headerAbove(wrap.current, top)
    const over = header ? Math.round(top) : 0
    const scroller = holder.current.querySelector<HTMLElement>('[data-chat-end-anchored]')
    if (scroller) {
      scroller.style.paddingBottom = `${under}px`
      reachUp(scroller, holder.current, header, over)
    }
  }, [])
  const wrapRef = useCallback(
    (node: unknown) => {
      observer.current?.disconnect()
      observer.current = null
      wrap.current = node instanceof HTMLElement ? node : null
      if (GLASS_ON && wrap.current) {
        // Its height changes with everything under it: the composer, a card, the keyboard.
        observer.current = new ResizeObserver(fit)
        observer.current.observe(wrap.current)
      }
    },
    [fit]
  )
  const holderRef = useCallback((node: unknown) => {
    holder.current = node instanceof HTMLElement ? node : null
  }, [])
  // Every commit: a chat switched in place mounts a new scroller at the same size.
  useLayoutEffect(() => {
    if (GLASS_ON) {
      fit()
    }
  })
  return { wrapRef, holderRef, holderStyle: GLASS_ON ? StyleSheet.absoluteFill : null }
}
