import { useLayoutEffect, useRef } from 'react'

const ARRIVE: KeyframeAnimationOptions = { duration: 200, easing: 'ease-out' }
const REPLACE: KeyframeAnimationOptions = { duration: 120, easing: 'ease-out' }

/** The items that changed place, not the ones they only shifted along. */
export function movedItems<Item>(before: readonly Item[], after: readonly Item[]): Set<Item> {
  const kept = new Set(after)
  const old = before.filter((item) => kept.has(item))
  const from = new Map(old.map((item, at) => [item, at]))
  const now = after.filter((item) => from.has(item))
  const to = new Map(now.map((item, at) => [item, at]))
  const distance = (item: Item) => Math.abs(from.get(item)! - to.get(item)!)
  const moved = new Set<Item>()
  for (let a = 0, b = 0; a < old.length && b < now.length;) {
    if (old[a] === now[b]) {
      a += 1
      b += 1
    } else if (moved.has(old[a])) {
      a += 1
    } else if (moved.has(now[b])) {
      b += 1
    } else {
      moved.add(distance(old[a]) >= distance(now[b]) ? old[a] : now[b])
    }
  }
  return moved
}

/** Ref for a list of `WorkerDockGrow` items: one that arrives later opens its own height, and one
 *  that changes place fades in there (sliding would draw rows over each other). What the list opens
 *  with is simply there. CSS `@starting-style` cannot do this: it replays for every element React
 *  moves. */
export function useWorkerDockListMotion<List extends HTMLElement>({
  live = true
}: {
  /** A windowed list is not: its rows mount as they scroll in, which is no arrival. */
  live?: boolean
} = {}): React.RefObject<List | null> {
  const ref = useRef<List>(null)
  const last = useRef<{ list: List; items: Element[] } | null>(null)
  useLayoutEffect(() => {
    const list = ref.current
    if (!list || !live) {
      last.current = null
      return
    }
    const before = last.current?.list === list ? last.current.items : null
    const items = [...list.querySelectorAll('[data-worker-dock-grow]')].filter(
      (item) => item.parentElement?.closest('[data-worker-dock-grow-list]') === list
    )
    last.current = { list, items }
    if (
      !before ||
      items.every((item, at) => item === before[at]) ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const known = new Set(before)
    // Folding away, only what would change its height matters.
    const moved = list.closest('[inert]') ? new Set() : movedItems(before, items)
    for (const item of items) {
      if (!known.has(item)) {
        item.animate([{ gridTemplateRows: '0fr', opacity: 0 }, {}], ARRIVE)
      } else if (moved.has(item)) {
        item.animate([{ opacity: 0.4 }, {}], REPLACE)
      }
    }
  })
  return ref
}
