import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

export const PROJECT_ROW_ITEM = 'data-project-row-item'
export const PROJECT_ROW_MORE = 'more'

const MOVE = { duration: 280, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
const LEAVE = { duration: 280, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }
const NUDGE_PX = 10
const PIN_CONFIRM_MS = 900
/** The page's own color, so a chip hides the ones it passes over. */
const COVER = 'var(--chat-canvas)'

type Point = { x: number; y: number }
export type ProjectRowSnapshot = {
  /** The project the user changed. It passes over the others, and goes into or comes out of More. */
  acted: string | null
  pinChanged: boolean
  focused: string | null
  items: Map<string, Point & { copy: HTMLElement }>
}

function rowItems(row: HTMLElement): [string, HTMLElement][] {
  return Array.from(row.querySelectorAll<HTMLElement>(`[${PROJECT_ROW_ITEM}]`), (node) => [
    node.getAttribute(PROJECT_ROW_ITEM) ?? '',
    node
  ])
}

function position(node: HTMLElement): Point {
  const { left, top } = node.getBoundingClientRect()
  return { x: left, y: top }
}

export function takeProjectRowSnapshot(
  row: HTMLElement,
  acted: string | null,
  pinChanged: boolean
): ProjectRowSnapshot {
  const focused = document.activeElement?.closest(`[${PROJECT_ROW_ITEM}]`)
  const items: ProjectRowSnapshot['items'] = new Map()
  for (const [id, node] of rowItems(row)) {
    const copy = document.importNode(node, true)
    items.set(id, { ...position(node), copy })
  }
  return {
    acted,
    pinChanged,
    focused: focused && row.contains(focused) ? focused.getAttribute(PROJECT_ROW_ITEM) : null,
    items
  }
}

/** Moves every item from its place in `snapshot`; items that are gone play out in `leaving`. */
export function playProjectRowMotion(
  row: HTMLElement,
  leaving: HTMLElement,
  snapshot: ProjectRowSnapshot
): Animation[] {
  leaving.replaceChildren()
  const still = readPrefersReducedMotion()
  const items = new Map(rowItems(row))
  const more = items.get(PROJECT_ROW_MORE)
  const moreNow = more ? position(more) : null
  const moreWas = snapshot.items.get(PROJECT_ROW_MORE)
  const running: Animation[] = []
  for (const [id, node] of items) {
    const was = snapshot.items.get(id)
    const now = position(node)
    const acted = id === snapshot.acted
    const layer = acted ? { zIndex: 20, backgroundColor: COVER } : { zIndex: 0 }
    const from = was ?? (acted && moreWas ? moreWas : { x: now.x + NUDGE_PX, y: now.y })
    const moved = Math.abs(from.x - now.x) >= 1 || Math.abs(from.y - now.y) >= 1
    if (moved) {
      const opacity = was ? (still ? 0.4 : 1) : 0
      const start = still ? 'none' : `translate(${from.x - now.x}px, ${from.y - now.y}px)`
      running.push(
        node.animate(
          [
            { transform: start, opacity, ...layer },
            { opacity: 1, offset: 0.4, ...layer },
            { transform: 'none', opacity: 1, ...layer }
          ],
          MOVE
        )
      )
    }
    if (acted && snapshot.pinChanged) {
      // The chip may have left the pointer, so show its new pin for a moment.
      const shown = { opacity: 1, scale: 1 }
      const pin = node.querySelector('[data-project-pin]')
      if (pin) {
        running.push(pin.animate([shown, shown], PIN_CONFIRM_MS))
      }
    }
  }
  const origin = position(row)
  for (const [id, { x, y, copy }] of snapshot.items) {
    if (items.has(id) || still) {
      continue
    }
    const acted = id === snapshot.acted
    const to = acted && moreNow ? { x: moreNow.x - x, y: moreNow.y - y } : { x: NUDGE_PX, y: 0 }
    copy.removeAttribute(PROJECT_ROW_ITEM)
    copy.querySelector('[role="status"]')?.remove()
    copy.style.transform = ''
    copy.style.position = 'absolute'
    copy.style.backgroundColor = acted ? COVER : ''
    copy.style.left = `${x - origin.x}px`
    copy.style.top = `${y - origin.y}px`
    leaving.append(copy)
    const leave = copy.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: acted ? 1 : 0, offset: 0.5 },
        {
          opacity: 0,
          transform: `translate(${to.x}px, ${to.y}px) scale(${acted ? 0.85 : 1})`
        }
      ],
      LEAVE
    )
    leave.onfinish = () => copy.remove()
    running.push(leave)
  }
  if (
    snapshot.focused &&
    !items.has(snapshot.focused) &&
    document.activeElement === document.body
  ) {
    more?.querySelector('button')?.focus({ preventScroll: true })
  }
  return running
}
