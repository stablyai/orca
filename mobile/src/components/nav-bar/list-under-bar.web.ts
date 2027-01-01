// A list that starts right under a bar is stretched up behind it and padded by the same amount, so
// its rows pass under the glass while every scroll offset stays what it was.

const TOUCHING_PX = 1.5
export const UNDER_BAR = '--under-bar'
/** On a chat's scroller while it reaches up under the bar; it opens at its end, so it says so itself. */
export const CHAT_UNDER = 'chatUnderBar'
export const CHAT_UNDER_EVENT = 'chatunderbar'
/** The padding a list had of its own, the box that moves up (the list, or the one clipping it), and how far it is up. */
type Stretch = { own: number; box: HTMLElement; by: number }
const stretches = new WeakMap<HTMLElement, Stretch>()

export const isChat = (list: HTMLElement): boolean => 'chatEndAnchored' in list.dataset

const isScroller = (node: HTMLElement): boolean =>
  node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)

/** The screen a bar tops: the first box around it that holds more than the bar. */
export function screenOf(bar: HTMLElement): HTMLElement | null {
  let screen = bar.parentElement
  while (screen && screen.childElementCount === 1) {
    screen = screen.parentElement
  }
  return screen
}

/** The list a touch or wheel is about to move, if it belongs to the screen beside `bar`. */
export function listFor(target: EventTarget | null, bar: HTMLElement): HTMLElement | null {
  const screen = screenOf(bar)
  if (!(target instanceof Element) || !screen?.contains(target) || bar.contains(target)) {
    return null
  }
  for (let node: Element | null = target; node && node !== screen; node = node.parentElement) {
    if (node instanceof HTMLElement && isScroller(node)) {
      // A chat stretches its own box, once its header is right above it.
      return isChat(node) && !(CHAT_UNDER in node.dataset) ? null : node
    }
  }
  return null
}

/** What to move up under `bar`, or null where the list can't reach it. */
function boxUnder(list: HTMLElement, bar: HTMLElement): HTMLElement | null {
  const box = list.getBoundingClientRect()
  const edge = bar.getBoundingClientRect()
  if (Math.abs(box.top - edge.bottom) > TOUCHING_PX || box.width < edge.width * 0.9) {
    return null
  }
  let outer = list
  for (let node = list.parentElement; node && !node.contains(bar); node = node.parentElement) {
    if (getComputedStyle(node).overflowY === 'visible') {
      continue
    }
    // Pull-to-refresh wraps its list in a clip of the same size, which can move with it.
    if (outer !== list || Math.abs(node.getBoundingClientRect().top - box.top) > TOUCHING_PX) {
      return null
    }
    outer = node
  }
  return outer
}

export type Header = {
  /** The bar and what wraps it, out to the list's sibling: the boxes a row has to pass behind. */
  boxes: HTMLElement[]
  /** Empty room over the bar, i.e. the status bar, which rows run on into. */
  above: number
}

export function headerOf(bar: HTMLElement, list: HTMLElement): Header {
  const boxes = [bar]
  let clear = true
  let box = bar
  for (;;) {
    clear &&= !box.previousElementSibling
    const outer = box.parentElement
    if (!outer) {
      return { boxes, above: 0 }
    }
    if (outer.contains(list)) {
      const room = bar.getBoundingClientRect().top - outer.getBoundingClientRect().top
      return { boxes, above: clear ? Math.max(room, 0) : 0 }
    }
    boxes.push(outer)
    box = outer
  }
}

function stretch(list: HTMLElement, height: number, kept: Stretch) {
  kept.by = height
  kept.box.style.marginTop = `${-height}px`
  // Where the refresh spinner stands: under the bar, not behind it.
  kept.box.style.setProperty(UNDER_BAR, `${height}px`)
  list.style.paddingTop = `${kept.own + height}px`
  list.style.scrollPaddingTop = `${height}px`
}

function stretchOf(list: HTMLElement, bar: HTMLElement): Stretch | null {
  const known = stretches.get(list)
  if (known) {
    return known
  }
  const box = boxUnder(list, bar)
  if (!box) {
    return null
  }
  const own = Number.parseFloat(getComputedStyle(list).paddingTop) || 0
  const kept = { own, box, by: 0 }
  stretches.set(list, kept)
  return kept
}

/** Puts the list up behind the bar, or back below it once something stands between them; true while it is up. */
function stretchToReach(list: HTMLElement, bar: HTMLElement, above: number): boolean {
  const kept = stretchOf(list, bar)
  if (!kept) {
    return false
  }
  const laidTop = kept.box.getBoundingClientRect().top + kept.by
  const touching = Math.abs(laidTop - bar.getBoundingClientRect().bottom) <= TOUCHING_PX
  const height = touching ? bar.offsetHeight + above : 0
  if (height !== kept.by) {
    stretch(list, height, kept)
  }
  return touching
}

/** Runs `list` under `bar`; null where it can't, and the bar stays opaque over it. */
export function fitListUnder(list: HTMLElement, bar: HTMLElement): Header | null {
  const header = headerOf(bar, list)
  const under = isChat(list) ? CHAT_UNDER in list.dataset : stretchToReach(list, bar, header.above)
  if (!under) {
    return null
  }
  // The list comes later in the page, so its rows would paint over a header with no layer of its own.
  header.boxes.at(-1)?.style.setProperty('z-index', '1')
  return header
}
