import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import type { ListRows } from './list-moves'
import { MOTION_ROLES } from './motion-roles'
import { cubicBezierCss, EASE_OUT_CSS, SHEET_CURVE } from './sheet-motion-values'

const ARRIVE_MS = 150
// A new row waits until the ones it pushed down have mostly left its place.
const ARRIVE_DELAY_MS = 100
const running = new WeakMap<HTMLElement, Animation>()

function mounted(rows: ListRows): [string, HTMLElement][] {
  return [...rows].filter(
    (row): row is [string, HTMLElement] => row[1] instanceof HTMLElement && row[1].isConnected
  )
}

/** Where every row is drawn now, also part way through a slide. */
export function readRowTops(rows: ListRows): ReadonlyMap<string, number> {
  return new Map(mounted(rows).map(([key, node]) => [key, node.getBoundingClientRect().top]))
}

/** Slides the rows that moved from `before` to where the list now has them, and fades in the ones among them. */
export function slideRows(rows: ListRows, before: ReadonlyMap<string, number>): void {
  const nodes = mounted(rows)
  nodes.forEach(([, node]) => running.get(node)?.cancel())
  const screen = window.innerHeight
  const onScreen = (top: number, height: number) => top + height > 0 && top < screen
  const placed = nodes.map(([key, node]) => {
    const { top, height } = node.getBoundingClientRect()
    const from = before.get(key)
    const shown = onScreen(top, height) || (from !== undefined && onScreen(from, height))
    return { node, by: from === undefined ? null : from - top, shown }
  })
  const moved = placed.filter(({ by, shown }) => by !== null && Math.abs(by) >= 1 && shown)
  // Rows loaded below move nothing, so they just show.
  if (moved.length === 0) {
    return
  }
  const reduceMotion = readReduceMotion()
  if (!reduceMotion) {
    for (const { node, by } of moved) {
      const from = Math.max(-screen, Math.min(screen, by ?? 0))
      const slide = node.animate(
        [{ transform: `translateY(${from}px)` }, { transform: 'translateY(0)' }],
        { duration: MOTION_ROLES.listChange.ms, easing: cubicBezierCss(SHEET_CURVE) }
      )
      running.set(node, slide)
    }
  }
  for (const { node, by, shown } of placed) {
    if (by === null && shown) {
      const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: ARRIVE_MS,
        delay: reduceMotion ? 0 : ARRIVE_DELAY_MS,
        easing: EASE_OUT_CSS,
        fill: 'backwards'
      })
      running.set(node, fade)
    }
  }
}
