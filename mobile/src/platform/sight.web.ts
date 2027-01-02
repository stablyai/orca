import { SECOND_TAP_MS } from '../components/motion/sheet-motion-values'

const LOOK_AGAIN_MS = 50
// Looks grow this far apart in about two seconds, then stop: a touch, or a sheet that goes, starts them again.
const LAST_LOOK_MS = 500
// Down its middle: a list can cut off a part of it.
const SPOTS = [0.5, 0.1, 0.9]
/** For a clear layer that only takes touches: what is under it can be read. */
export const SEE_THROUGH = 'data-see-through'

type Sight = { onScreen: boolean; since: number | null; place: DOMRect | null }

/** Since when each has lain in sight at one place; null while it can't be read, such as under a sheet. */
const sights = new Map<Element, Sight>()
let timer: ReturnType<typeof setTimeout> | undefined
let edges: IntersectionObserver | undefined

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

/** Its place no longer lies under it: a sheet on its way up, not a card that settles by a few points. */
const hasLeft = (from: DOMRect | null, { left, top, width, height }: DOMRect): boolean =>
  from === null || Math.abs(left - from.left) > width / 2 || Math.abs(top - from.top) > height / 2

/** Looks what can be read now, and for a while again, until all that is on the screen has been for a moment. */
export const lookAround = (): void => look(LOOK_AGAIN_MS)

function look(wait: number): void {
  clearTimeout(timer)
  if (document.visibilityState !== 'visible') {
    sights.forEach((sight) => (sight.since = null))
    return
  }
  const now = performance.now()
  let settled = true
  for (const [element, sight] of sights) {
    const box = element.getBoundingClientRect()
    if (!sight.onScreen || !isInSight(element, box)) {
      sight.since = null
    } else if (
      sight.since === null ||
      (now - sight.since < SECOND_TAP_MS && hasLeft(sight.place, box))
    ) {
      sight.since = now
      sight.place = box
    }
    settled &&= !sight.onScreen || (sight.since !== null && now - sight.since >= SECOND_TAP_MS)
  }
  if (!settled && wait < LAST_LOOK_MS) {
    timer = setTimeout(look, wait, wait * 1.2)
  }
}

export function watchSight(element: Element): () => void {
  if (edges === undefined) {
    edges = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const sight = sights.get(target)
        if (sight) {
          sight.onScreen = isIntersecting
        }
      }
      lookAround()
    })
    document.addEventListener('visibilitychange', lookAround)
    // Sheets, alerts and menus are children of the body for as long as they are drawn.
    new MutationObserver(lookAround).observe(document.body, { childList: true })
  }
  sights.set(element, { onScreen: false, since: null, place: null })
  edges.observe(element)
  return () => {
    sights.delete(element)
    edges?.unobserve(element)
  }
}

/** Whether what `target` lies in had been in sight for long enough as the finger came down. True outside any. */
export function wasRead(target: Element, landedAt: number): boolean {
  for (const [element, { since }] of sights) {
    if (element.contains(target) && (since === null || landedAt - since < SECOND_TAP_MS)) {
      return false
    }
  }
  return true
}
