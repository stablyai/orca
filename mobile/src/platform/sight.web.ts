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
  /** Under way to another place, after it could be read: its wait starts as it comes to rest. */
  sliding: boolean
  /** How long it takes to read. */
  readonly ms: number
  /** In a box that moves with the keyboard and what is typed, so nothing else comes to lie where it was. */
  readonly inBox: boolean
}

/** Since when each has lain in sight at one place: Infinity until a frame draws it there, null while something
 *  such as a sheet covers it. */
const sights = new Map<Element, Sight>()
let timer: ReturnType<typeof setTimeout> | undefined
let frame = 0
let edges: IntersectionObserver | undefined
let changes: MutationObserver | undefined
/** When the page last changed: rows can slide for a moment after it. A move nobody noted looks new to the next
 *  touch, which it ignores, so all that can move something counts. */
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
const slid = (from: number, to: number, end: number, endNow: number, by: number): boolean =>
  Math.min(Math.abs(to - from), Math.abs(endNow - end)) > Math.min((endNow - to) / 2, by)

const hasLeft = (from: DOMRect | null, box: DOMRect, by: number): boolean =>
  from === null ||
  slid(from.left, box.left, from.right, box.right, by) ||
  slid(from.top, box.top, from.bottom, box.bottom, by)

/** Drops what can't be read any more. What came counts from the frame that draws it, which on a slow phone is late. */
export function lookAround(): void {
  look(false)
  clearTimeout(timer)
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => lookOn(LOOK_AGAIN_MS))
}

function lookIn(ms: number, next: number): void {
  clearTimeout(timer)
  cancelAnimationFrame(frame)
  timer = setTimeout(() => {
    frame = requestAnimationFrame(() => lookOn(next))
  }, ms)
}

/** Looks again until all that is on the screen has been for a moment. */
function lookOn(wait: number): void {
  const { watching, settled } = look(true)
  if (watching && performance.now() - changedAt < SECOND_TAP_MS) {
    lookIn(LOOK_AGAIN_MS, LOOK_AGAIN_MS)
  } else if (!settled && wait < LAST_LOOK_MS) {
    lookIn(wait, wait * 1.2)
  }
}

function look(inFrame: boolean): { watching: boolean; settled: boolean } {
  if (document.visibilityState !== 'visible') {
    sights.forEach((sight) => (sight.since = null))
    return { watching: false, settled: true }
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
    const moved =
      !byHand && !(isRead && sight.inBox) && hasLeft(sight.place, box, sight.sliding ? 1 : MOVED_PX)
    // Once read, what covers it is asked at a touch, or as a sheet comes or goes.
    if (!(inFrame && isRead) && !isInSight(element, box)) {
      sight.since = null
    } else if (moved || sight.since === null || sight.since === Infinity) {
      sight.sliding ||= isRead
      sight.since = inFrame ? now : Infinity
      if (inFrame) {
        sight.place = box
      }
    } else {
      sight.sliding = false
      if (byHand) {
        sight.place = box
      }
    }
    settled &&= sight.since !== null && now - sight.since >= sight.ms
  }
  scrolled.clear()
  return { watching, settled }
}

function noteChange(): void {
  const now = performance.now()
  // While it keeps changing the next look is already due.
  if (now - changedAt >= SECOND_TAP_MS) {
    lookIn(LOOK_AGAIN_MS, LOOK_AGAIN_MS)
  }
  changedAt = now
}

/** Only while something watched is on the screen: a terminal that floods changes the page all the time. */
function listenWhileWatching(): void {
  if (![...sights.values()].some(({ onScreen }) => onScreen)) {
    changes?.disconnect()
    return
  }
  changes ??= new MutationObserver((records) => {
    noteChange()
    // Sheets, alerts and menus are children of the body for as long as they are drawn.
    if (records.some(({ type, target }) => type === 'childList' && target === document.body)) {
      lookAround()
    }
  })
  changes.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['style', 'class']
  })
}

function startWatching(): IntersectionObserver {
  const listen = { capture: true, passive: true }
  const noteScrolling = (): void => void (scrollingAt = performance.now())
  document.addEventListener('visibilitychange', lookAround)
  window.addEventListener('resize', noteChange)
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
  return new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const sight = sights.get(target)
      if (sight) {
        sight.onScreen = isIntersecting
      }
    }
    listenWhileWatching()
    lookAround()
  })
}

export function watchSight(
  element: Element,
  { ms = SECOND_TAP_MS, inBox = false } = {}
): () => void {
  edges ??= startWatching()
  sights.set(element, { onScreen: false, since: null, place: null, sliding: false, ms, inBox })
  edges.observe(element)
  return () => {
    sights.delete(element)
    edges?.unobserve(element)
    listenWhileWatching()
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
