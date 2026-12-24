import { useLayoutEffect, useRef } from 'react'

const TIMING: KeyframeAnimationOptions = { duration: 200, easing: 'ease-out' }

/** Ref for a list of `WorkerDockGrow` items: one that arrives later opens its own height, and with
 *  `moves` one that changes place slides there. What the list opens with is simply there. CSS
 *  `@starting-style` cannot do this: it replays for every element React moves. */
export function useWorkerDockListMotion<List extends HTMLElement>({
  live = true,
  moves = false
}: {
  /** A windowed list is not: its rows mount as they scroll in, which is no arrival. */
  live?: boolean
  /** Only for rows of one height, whose last known place is never stale. */
  moves?: boolean
} = {}): React.RefObject<List | null> {
  const ref = useRef<List>(null)
  const last = useRef<{ list: List; items: Element[]; tops: Map<Element, number> } | null>(null)
  useLayoutEffect(() => {
    const list = ref.current
    if (!list || !live) {
      last.current = null
      return
    }
    const before = last.current?.list === list ? last.current : null
    const items = [...list.querySelectorAll<HTMLElement>(':scope [data-worker-dock-grow]')].filter(
      (item) => item.parentElement?.closest('[data-worker-dock-grow-list]') === list
    )
    if (before && items.every((item, at) => item === before.items[at])) {
      before.items = items
      return
    }
    const top = (item: HTMLElement) => item.offsetTop
    const tops = new Map<Element, number>(moves ? items.map((item) => [item, top(item)]) : [])
    last.current = { list, items, tops }
    if (!before || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }
    const known = new Set(before.items)
    for (const item of items.filter((item) => !known.has(item))) {
      item.animate([{ gridTemplateRows: '0fr', opacity: 0 }, {}], TIMING)
    }
    // Read after the arrivals shrank, so a slide starts exactly where the row was.
    const slides = items.flatMap((item) => {
      const from = before.tops.get(item)
      const by = from === undefined ? 0 : from - top(item)
      return by ? [{ item, by }] : []
    })
    for (const { item, by } of slides) {
      item.animate([{ transform: `translateY(${by}px)` }, {}], TIMING)
    }
  })
  return ref
}
