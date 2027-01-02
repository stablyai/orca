/** Plugin page icons are one ordered list: the first that fit are visible, the rest continue inside More. */
export type PluginPageMove = { visible: readonly string[]; more: readonly string[] }
export type PluginPageLayout = PluginPageMove & {
  /** The open page, which always keeps a visible slot. */
  open: string | null
  /** Its own place in the list. Past the visible slots, it only borrows the last one while open. */
  openIndex: number
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index])

export function pluginPageLayout(
  shown: readonly string[],
  visible: ReadonlySet<string>,
  open: string | null
): PluginPageLayout {
  return {
    visible: shown.filter((id) => visible.has(id)),
    more: shown.filter((id) => !visible.has(id)),
    open,
    openIndex: open === null ? -1 : shown.indexOf(open)
  }
}

/** The first `slots` ids, holding one slot for the open page. */
export function visiblePluginPages(
  shown: readonly string[],
  slots: number,
  open: string | null
): Set<string> {
  const first = shown.slice(0, slots)
  return new Set(
    open === null || first.includes(open)
      ? first
      : [...shown.filter((id) => id !== open).slice(0, Math.max(0, slots - 1)), open]
  )
}

const borrowsSlot = (layout: PluginPageLayout): boolean => layout.openIndex >= layout.visible.length
/** Visible slots besides the open page's. */
const freeSlots = (layout: PluginPageLayout): number =>
  layout.visible.length - (layout.open === null ? 0 : 1)
const othersBut = (layout: PluginPageLayout, id: string): string[] =>
  [...layout.visible, ...layout.more].filter((other) => other !== layout.open && other !== id)

function splitWithOpenAt(layout: PluginPageLayout, others: string[], slot: number): PluginPageMove {
  const free = freeSlots(layout)
  const visible = others.slice(0, free)
  if (layout.open !== null) {
    visible.splice(slot, 0, layout.open)
  }
  return { visible, more: others.slice(free) }
}

/** First in More; null for the open page, which can't go there, and when More holds no pages. */
export function movePluginPageIntoMore(
  layout: PluginPageLayout,
  id: string
): PluginPageMove | null {
  const from = layout.visible.indexOf(id)
  if (id === layout.open || from === -1 || layout.more.length === 0) {
    return null
  }
  const others = othersBut(layout, id)
  others.splice(freeSlots(layout), 0, id)
  const openSlot = layout.open === null ? -1 : layout.visible.indexOf(layout.open)
  const last = openSlot === layout.visible.length - 1
  return splitWithOpenAt(
    layout,
    others,
    last ? freeSlots(layout) : openSlot - (from < openSlot ? 1 : 0)
  )
}

/** Last of the visible pages; the one it displaces becomes first in More. */
export function movePluginPageOutOfMore(
  layout: PluginPageLayout,
  id: string
): PluginPageMove | null {
  const free = freeSlots(layout)
  if (!layout.more.includes(id) || free === 0) {
    return null
  }
  const others = othersBut(layout, id)
  others.splice(free - 1, 0, id)
  return splitWithOpenAt(
    layout,
    others,
    layout.open === null ? -1 : layout.visible.indexOf(layout.open)
  )
}

function swapped(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids]
  next[from] = ids[to]
  next[to] = ids[from]
  return next
}

/** One step earlier or later, crossing into or out of More at its edge. */
export function stepPluginPage(
  layout: PluginPageLayout,
  id: string,
  delta: -1 | 1
): PluginPageMove | null {
  const inMore = layout.more.indexOf(id)
  if (inMore !== -1) {
    const to = inMore + delta
    if (to < 0) {
      return movePluginPageOutOfMore(layout, id)
    }
    return to < layout.more.length
      ? { visible: layout.visible, more: swapped(layout.more, inMore, to) }
      : null
  }
  const from = layout.visible.indexOf(id)
  const to = from + delta
  if (from === -1 || to < 0) {
    return null
  }
  return to >= layout.visible.length || (borrowsSlot(layout) && layout.visible[to] === layout.open)
    ? movePluginPageIntoMore(layout, id)
    : { visible: swapped(layout.visible, from, to), more: layout.more }
}

/** Before the visible page at `slot`, or last when `slot` is past them all. */
export function dropPluginPageAt(
  layout: PluginPageLayout,
  id: string,
  slot: number
): PluginPageMove {
  const from = layout.visible.indexOf(id)
  // A borrowed slot stays last, so nothing lands after it.
  const end = layout.visible.length - (borrowsSlot(layout) && id !== layout.open ? 1 : 0)
  const to = Math.min(slot, end)
  const visible = layout.visible.filter((other) => other !== id)
  visible.splice(to > from ? to - 1 : to, 0, id)
  return { visible, more: layout.more }
}

/** `order` (every page, hidden ones too) after `move`; null when nothing changes or the pages did. */
export function arrangePluginPages(
  order: readonly string[],
  layout: PluginPageLayout,
  id: string,
  move: PluginPageMove | null
): string[] | null {
  if (!move || (sameIds(move.visible, layout.visible) && sameIds(move.more, layout.more))) {
    return null
  }
  const next = [...move.visible, ...move.more].filter((other) => other !== layout.open)
  if (layout.open !== null) {
    const keepsPlace = borrowsSlot(layout) && id !== layout.open
    next.splice(keepsPlace ? layout.openIndex : move.visible.indexOf(layout.open), 0, layout.open)
  }
  if (!next.every((other) => order.includes(other))) {
    return null
  }
  const moved = new Set(next)
  let index = 0
  return order.map((other) => (moved.has(other) ? next[index++] : other))
}
