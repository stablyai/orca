import { SECOND_TAP_MS } from '../components/motion/sheet-motion-values'

const LOOK_AGAIN_MS = 50
// Looks grow this far apart in about two seconds, then stop: a touch, or a sheet that goes, starts them again.
const LAST_LOOK_MS = 500
// Down its middle: a list can cut off a part of it.
const SPOTS = [0.5, 0.1, 0.9]
// Half a button: from here on another one can lie where it was.
const MOVED_PX = 22
// A glide scrolls every frame, and a slow phone's frames are long.
const GLIDING_MS = 250
/** For a clear layer that only takes touches: what is under it can be read. */
export const SEE_THROUGH = 'data-see-through'

type Sight = {
  onScreen: boolean
  since: number | null
  place: DOMRect | null
  /** How long it takes to read. */
  readonly ms: number
  /** In a box that moves with the keyboard and what is typed, so nothing else comes to lie where it was. */
  readonly inBox: boolean
}

/** Since when each has lain in sight at one place; null while it can't be read, such as under a sheet. */
const sights = new Map<Element, Sight>()
let timer: ReturnType<typeof setTimeout> | undefined
let edges: IntersectionObserver | undefined
/** When the page last changed: rows can slide for a moment after it. */
let changedAt = -Infinity
let scrollingAt = -Infinity
/** The lists the finger has scrolled since the last look: what lies in them moved with it. */
const scrolled = new Set<EventTarget>()

function isInSight(element: Element, box: DOMRect): boolean {
  const x = box.left + box.width / 2
  const top = Math.max(0, box.top)
  const height = Math.min(window.innerHeight, box.bottom) - top
  return SPOTS.some((down) => {
    const y = top + height * down
    const first = document.elementFromPoint(x, y)
    const hit = first?.hasAttribute(SEE_THROUGH) ? document.elementsFromPoint(x, y)[1] : first
    // What it lies in is hit while a list takes no touches; only something else can cover it.
    return hit && (element.contains(hit) || hit.contains(element))
  })
}

/** Neither edge stayed near where it was: a row that closed up, not a bar that takes one button more. */
const slid = (from: number, to: number, end: number, endNow: number): boolean =>
  Math.min(Math.abs(to - from), Math.abs(endNow - end)) > Math.min((endNow - to) / 2, MOVED_PX)

const hasLeft = (from: DOMRect | null, box: DOMRect): boolean =>
  from === null ||
  slid(from.left, box.left, from.right, box.right) ||
  slid(from.top, box.top, from.bottom, box.bottom)

/** Looks what can be read now, and for a while again, until all that is on the screen has been for a moment. */
export const lookAround = (): void => look(LOOK_AGAIN_MS, true)

/** `anew` asks again what covers those already read; else only whether they moved. */
function look(wait: number, anew = false): void {
  clearTimeout(timer)
  timer = undefined
  if (document.visibilityState !== 'visible') {
    sights.forEach((sight) => (sight.since = null))
    return
  }
  const now = performance.now()
  let settled = true
  let watching = false
  for (const [element, sight] of sights) {
    if (!sight.onScreen) {
      sight.since = null
      continue
    }
    watching = true
    const box = element.getBoundingClientRect()
    const byHand = [...scrolled].some((list) => list instanceof Node && list.contains(element))
    const isRead = sight.since !== null && now - sight.since >= sight.ms
    if ((anew || !isRead) && !isInSight(element, box)) {
      sight.since = null
    } else if (
      sight.since === null ||
      (!byHand && !(isRead && sight.inBox) && hasLeft(sight.place, box))
    ) {
      sight.since = now
      sight.place = box
    } else if (byHand) {
      sight.place = box
    }
    settled &&= sight.since !== null && now - sight.since >= sight.ms
  }
  scrolled.clear()
  if (watching && now - changedAt < SECOND_TAP_MS) {
    timer = setTimeout(look, LOOK_AGAIN_MS, LOOK_AGAIN_MS)
  } else if (!settled && wait < LAST_LOOK_MS) {
    timer = setTimeout(look, wait, wait * 1.2)
  }
}

function noteChange(): void {
  const now = performance.now()
  // While it keeps changing the next look is already due.
  if (now - changedAt >= SECOND_TAP_MS) {
    clearTimeout(timer)
    timer = setTimeout(look, LOOK_AGAIN_MS, LOOK_AGAIN_MS)
  }
  changedAt = now
}

function startWatching(): IntersectionObserver {
  const listen = { capture: true, passive: true }
  const noteScrolling = (): void => void (scrollingAt = performance.now())
  document.addEventListener('visibilitychange', lookAround)
  document.addEventListener('touchmove', noteScrolling, listen)
  document.addEventListener('wheel', noteScrolling, listen)
  document.addEventListener(
    'scroll',
    ({ target }) => {
      if (target && performance.now() - scrollingAt < GLIDING_MS) {
        noteScrolling()
        scrolled.add(target)
        noteChange()
      }
    },
    listen
  )
  new MutationObserver((changes) => {
    noteChange()
    // Sheets, alerts and menus are children of the body for as long as they are drawn.
    if (changes.some(({ target }) => target === document.body)) {
      lookAround()
    }
  }).observe(document.body, { childList: true, subtree: true })
  return new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const sight = sights.get(target)
      if (sight) {
        sight.onScreen = isIntersecting
      }
    }
    lookAround()
  })
}

export function watchSight(
  element: Element,
  { ms = SECOND_TAP_MS, inBox = false } = {}
): () => void {
  edges ??= startWatching()
  sights.set(element, { onScreen: false, since: null, place: null, ms, inBox })
  edges.observe(element)
  return () => {
    sights.delete(element)
    edges?.unobserve(element)
  }
}

/** Whether what `target` lies in had been in sight for long enough as the finger came down. True outside any. */
export function wasRead(target: Element, landedAt: number): boolean {
  for (const [element, { since, ms }] of sights) {
    if (element.contains(target) && (since === null || landedAt - since < ms)) {
      return false
    }
  }
  return true
}

/** Whether something has come over what `target` lies in, such as a sheet. */
export function isCovered(target: Element): boolean {
  for (const [element, { since }] of sights) {
    if (since === null && element.contains(target)) {
      return true
    }
  }
  return false
}
