import { pressRules } from 'react-native-web/dist/modules/usePressEvents/PressResponder'

const CONTROL = 'a, button, [tabindex]'
// Two taps that start this close together are one double tap.
const DOUBLE_TAP_MS = 350
// Nobody answers what a tap brought up sooner than this after it shows, which on a slow phone is late.
const TOO_SOON_TO_ANSWER_MS = 200
const NEAR_PX = 40

type Tap = { control: Element; x: number; y: number; at: number }

let last: (Tap & { until: number; settledAt: number }) | null = null

/** What the last tap set moving comes to rest under the finger in `ms`: a double tap lasts at least until then. */
export function stretchDoubleTap(ms: number): void {
  if (last !== null) {
    last.settledAt = performance.now() + ms
    last.until = Math.max(last.until, last.settledAt)
  }
}

/**
 * The second half of a double tap lands on whatever has just slid, opened or closed under the finger, so a
 * tap this close after the last one, in time and place, is ignored on another control. Not when the last
 * one is still there: then nothing moved, and neighbouring keys can be 28 px apart.
 */
export function startIgnoringRepeatTaps(): void {
  let down: Tap | null = null
  let isRepeat = false
  pressRules.ignoresTouch = () => isRepeat

  document.addEventListener(
    'pointerdown',
    ({ target, clientX: x, clientY: y, timeStamp: at, isPrimary }) => {
      if (!(target instanceof Element)) {
        return
      }
      down = { control: target.closest(CONTROL) ?? target, x, y, at }
      isRepeat =
        last !== null &&
        // Another finger is not a second tap.
        isPrimary &&
        at < last.until &&
        Math.hypot(x - last.x, y - last.y) <= NEAR_PX &&
        !last.control.contains(target) &&
        !last.control.contains(document.elementFromPoint(last.x, last.y))
    },
    { capture: true, passive: true }
  )
  // An ignored touch still scrolls and drags. It must not take the focus, which would drop the keyboard.
  const swallow = (event: Event): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  document.addEventListener('mousedown', (event) => isRepeat && swallow(event), true)
  document.addEventListener(
    'click',
    (event) => {
      // A keyboard's or a screen reader's has no pointer behind it.
      if (event.detail === 0 || down === null) {
        return
      }
      if (isRepeat && last !== null) {
        swallow(event)
        last.until = Math.max(last.until, down.at + DOUBLE_TAP_MS)
        return
      }
      const tap = { ...down, until: Infinity, settledAt: 0 }
      last = tap
      requestAnimationFrame(() => {
        tap.until = Math.max(
          tap.at + DOUBLE_TAP_MS,
          performance.now() + TOO_SOON_TO_ANSWER_MS,
          tap.settledAt
        )
      })
    },
    true
  )
}
