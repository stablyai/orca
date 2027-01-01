import { pressRules } from 'react-native-web/dist/modules/usePressEvents/PressResponder'
import { isCovered, lookAround, wasRead } from './sight.web'

const CONTROL = 'a, button, [tabindex]'
const TEXT_FIELD = 'input, textarea, [contenteditable="true"]'
// Two taps that start this close together are one double tap.
const DOUBLE_TAP_MS = 350
// Nobody answers what a tap brought up sooner than this after it shows, which on a slow phone is late, nor
// finds a row again sooner than this after it stopped.
const TOO_SOON_TO_ANSWER_MS = 200
// On the spot just tapped there is nothing to find: the next row's button lies where the last one was.
const TOO_SOON_TO_REPEAT_MS = 120
const NEAR_PX = 40
/** For a Back or Next that stays in place while it leads further: its double tap is one press too. */
export const MOVES_ON = { dataSet: { movesOn: '' } }

type Down = { control: Element; x: number; y: number; at: number }
type Tap = Down & {
  /** Where every control was as the finger lifted, the ones drawn on top last. */
  places: ReadonlyMap<Element, DOMRect>
  /** What starts to move until then is this tap's doing. */
  causesUntil: number
  settledAt: number
  /** For a tap on the same spot. */
  until: number
  /** For one on a row that moved. */
  rowsUntil: number
}

let last: Tap | null = null
let landedAt: number | null = null
let down: Down | null = null
let ignored: 'double' | 'moved' | 'unread' | null = null

/** When the finger behind the press being handled came down; now for a key's or a screen reader's. */
export const pressLandedAt = (): number => landedAt ?? performance.now()

const isTouchIgnored = (): boolean => ignored !== null

/** For the terminal, which reads touches itself: when the last one landed. Never for one no button would have
 *  counted, as on what a sheet covered until just then. */
export const touchLandedAt = (): number =>
  isTouchIgnored() ? -Infinity : (down?.at ?? performance.now())

/** As a finger lifts: how to handle its press should the browser send no click for it. */
export function pressWithoutClick(): ((press: () => void) => void) | null {
  const touch = down
  if (touch === null || isTouchIgnored()) {
    return null
  }
  return (press) => {
    // Its click can have come by now and been ignored, or a sheet come over it.
    if ((down === touch && isTouchIgnored()) || isCovered(touch.control)) {
      return
    }
    landedAt = touch.at
    press()
    landedAt = null
  }
}

/** What the last tap set moving comes to rest under the finger in `ms`: a double tap lasts at least until then. */
export function stretchDoubleTap(ms: number): void {
  if (last !== null) {
    last.settledAt = Math.max(last.settledAt, performance.now() + ms)
    last.until = Math.max(last.until, last.settledAt)
  }
}

/** Rows start to close up or make room, for `ms`. */
export function noteRowsMoving(ms: number): void {
  if (last !== null && performance.now() < last.causesUntil) {
    stretchDoubleTap(ms + TOO_SOON_TO_REPEAT_MS)
    last.rowsUntil = Math.max(last.rowsUntil, performance.now() + ms + TOO_SOON_TO_ANSWER_MS)
  }
}

const covers = ({ left, right, top, bottom }: DOMRect, x: number, y: number): boolean =>
  left <= x && x < right && top <= y && y < bottom

function placesOnScreen(): Map<Element, DOMRect> {
  const places = new Map<Element, DOMRect>()
  for (const control of document.querySelectorAll(CONTROL)) {
    const place = control.getBoundingClientRect()
    if (place.width > 0 && place.bottom > 0 && place.top < window.innerHeight) {
      places.set(control, place)
    }
  }
  return places
}

function listAround(element: Element): Element | null {
  let at = element.parentElement
  while (at !== null && !/auto|scroll/.test(getComputedStyle(at).overflow)) {
    at = at.parentElement
  }
  return at
}

/** The row this was meant for has moved on in its list, and another one lies here now. */
function tookAnothersPlace({ control, x, y }: Down, { places }: Tap): boolean {
  const before = places.get(control)
  if (before && covers(before, x, y)) {
    return false
  }
  const aimedAt = [...places].findLast(([, place]) => covers(place, x, y))?.[0]
  if (aimedAt === undefined) {
    return false
  }
  return aimedAt.isConnected
    ? !covers(aimedAt.getBoundingClientRect(), x, y) && listAround(aimedAt) === listAround(control)
    : before !== undefined
}

/** Its sheet or menu is still on the way, and will bring something else under the finger. */
function isPassingBy({ control, x, y }: Down, tap: Tap): boolean {
  for (let at: Element | null = control; at && !at.contains(tap.control); at = at.parentElement) {
    for (const { effect, playState } of at.getAnimations()) {
      const end = effect instanceof KeyframeEffect && effect.getKeyframes().at(-1)?.transform
      if (
        playState !== 'running' ||
        typeof end !== 'string' ||
        // A share of its own size, as only a page on its way out goes: a matrix can't be read from it.
        end.includes('%') ||
        effect?.getComputedTiming().endTime === Infinity
      ) {
        continue
      }
      const style = getComputedStyle(at)
      const now = new DOMMatrixReadOnly(style.transform)
      const box = at.getBoundingClientRect()
      const [originX, originY] = style.transformOrigin.split(' ').map(parseFloat)
      const centerX = box.left - now.e + originX * now.a
      const centerY = box.top - now.f + originY * now.d
      // Where on the screen now is what comes to rest under the finger.
      const meant = new DOMMatrix()
        .translate(centerX, centerY)
        .multiply(now)
        .multiply(new DOMMatrix(end).inverse())
        .translate(-centerX, -centerY)
        .transformPoint({ x, y })
      return !covers(control.getBoundingClientRect(), meant.x, meant.y)
    }
  }
  return false
}

/** Typing answers nothing, so a field takes the finger at once. */
const isUnread = (target: EventTarget | null, landedAt: number): boolean =>
  target instanceof Element && !target.closest(TEXT_FIELD) && !wasRead(target, landedAt)

/**
 * Right after a tap the page moves under the finger, and the next one can land on something nobody aimed at.
 * That one is ignored. The same control pressed again always counts, but for one that MOVES_ON.
 * One that answers something counts only once it could be read.
 */
export function startIgnoringRepeatTaps(): void {
  pressRules.ignoresTouch = isTouchIgnored

  const listen = { capture: true, passive: true }
  document.addEventListener(
    'pointerdown',
    ({ target, clientX: x, clientY: y, timeStamp: at, isPrimary }) => {
      // Another finger is not a second tap, and the press stays the first one's.
      if (!(target instanceof Element) || !isPrimary) {
        return
      }
      down = { control: target.closest(CONTROL) ?? target, x, y, at }
      // What is under a sheet as its button is pressed has to come into sight again.
      lookAround()
      ignored = isUnread(target, at) ? 'unread' : null
      if (ignored !== null || last === null) {
        return
      }
      const again = last.control.contains(target)
      if (again && !last.control.closest('[data-moves-on]')) {
        return
      }
      if (Math.hypot(x - last.x, y - last.y) <= NEAR_PX) {
        // A double tap. Not when the last control is still there: then nothing moved, and keys can be 28 px apart.
        if (
          at < last.until &&
          (again || !last.control.contains(document.elementFromPoint(last.x, last.y)))
        ) {
          ignored = 'double'
        }
      } else if (
        at < Math.max(last.until, last.rowsUntil) &&
        !target.closest(TEXT_FIELD) &&
        (tookAnothersPlace(down, last) || isPassingBy(down, last))
      ) {
        ignored = 'moved'
      }
    },
    listen
  )
  // A scroll: from here on everything is somewhere else because the finger took it there.
  document.addEventListener(
    'pointercancel',
    () => {
      if (last !== null) {
        last.places = new Map()
      }
    },
    listen
  )
  // An ignored touch still scrolls and drags. It must not take the focus, which would drop the keyboard.
  const swallow = (event: Event): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  document.addEventListener('mousedown', (event) => ignored !== null && swallow(event), true)
  document.addEventListener(
    'click',
    (event) => {
      // A keyboard's or a screen reader's has no pointer behind it.
      if (event.detail === 0 || down === null) {
        return
      }
      // A press can make what it is on move, as Commit does when the keyboard goes. What else the click reaches
      // came there since, or lies beside: the browser gives a button the taps that just miss it.
      const elsewhere =
        event.target instanceof Element && event.target.closest(CONTROL) !== down.control
      if (
        ignored === null &&
        (isCovered(down.control) || (elsewhere && isUnread(event.target, down.at)))
      ) {
        ignored = 'unread'
      }
      if (ignored !== null) {
        swallow(event)
        if (ignored === 'double' && last !== null) {
          last.until = Math.max(last.until, down.at + DOUBLE_TAP_MS)
        }
        return
      }
      landedAt = down.at
      setTimeout(() => (landedAt = null))
      const tap: Tap = {
        ...down,
        places: placesOnScreen(),
        causesUntil: Infinity,
        settledAt: 0,
        until: Infinity,
        rowsUntil: 0
      }
      last = tap
      requestAnimationFrame(() => {
        tap.causesUntil = Math.max(
          tap.at + DOUBLE_TAP_MS,
          performance.now() + TOO_SOON_TO_ANSWER_MS
        )
        tap.until = Math.max(tap.causesUntil, tap.settledAt)
      })
    },
    true
  )
}
