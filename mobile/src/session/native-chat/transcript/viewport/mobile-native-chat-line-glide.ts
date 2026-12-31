import {
  CONTENT_RESIZE_MS,
  cubicBezierCss,
  SHEET_CURVE
} from '../../../../components/motion/sheet-motion-values'
import { readReduceMotion } from '../../../../platform/accessibility/use-reduced-motion.web'

const GLIDE = { duration: CONTENT_RESIZE_MS, easing: cubicBezierCss(SHEET_CURVE) }
export const MOBILE_NATIVE_CHAT_LIVE_LINE_ID = 'native-chat-live-line'
/** Further behind than this, two lines or so, is a chat catching up: the line would lie across its words. */
const FURTHEST_BEHIND = 64

type LinePlace = {
  line: Element
  row: Element
  /** The line's top under the last row's. */
  under: number
  /** How far it went down since the last layout, against the rows: a scroll moves both. */
  moved: number
}

/** Under a pinned message the reply grows into empty room and pushes the live line down it: the line
 *  glides there, over the row that took its place, instead of stepping. */
export function createMobileNativeChatLineGlide(onRowsResize: () => void) {
  let place: LinePlace | null = null
  let glide: { from: number; motion: Animation } | null = null
  let watched: HTMLElement | null = null
  // The empty room hides the rows' growth from the chat's own size.
  const observer =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => onRowsResize())

  const watch = (box: HTMLElement | null): void => {
    if (watched !== box) {
      observer?.disconnect()
      watched = box
      if (box) {
        observer?.observe(box)
      }
    }
  }
  const stop = (): void => {
    glide?.motion.cancel()
    glide = null
  }

  return {
    running: (): Animation[] => (glide?.motion.playState === 'running' ? [glide.motion] : []),
    /** Notes where the line is laid out; only the rows may be drawn `lowered` meanwhile. */
    read: (box: HTMLElement | null, lowered: number): void => {
      const before = place
      const row = box?.lastElementChild
      let line = box?.nextElementSibling
      while (line && line.getAttribute('data-testid') !== MOBILE_NATIVE_CHAT_LIVE_LINE_ID) {
        line = line.nextElementSibling
      }
      watch(line ? box : null)
      if (!row || !line) {
        place = null
        return
      }
      const { top } = line.getBoundingClientRect()
      const under = top + lowered - row.getBoundingClientRect().top
      const known = before?.line === line && before.row.parentElement === box ? before : null
      const moved = known ? top + lowered - known.row.getBoundingClientRect().top - known.under : 0
      place = { line, row, under, moved }
    },
    /** After each layout: `eases` unless the line keeps still or another motion already moves it. */
    play: (eases: boolean, canvas: () => string): void => {
      if (!place || !eases || readReduceMotion()) {
        stop()
        return
      }
      const { line, moved } = place
      if (Math.abs(moved) < 0.5) {
        return
      }
      const done = glide?.motion.effect?.getComputedTiming().progress ?? 1
      const from = (glide?.from ?? 0) * (1 - done) - moved
      stop()
      if (Math.abs(from) > FURTHEST_BEHIND) {
        return
      }
      const backgroundColor = canvas()
      const frames = [from, 0].map((y) => ({ transform: `translateY(${y}px)`, backgroundColor }))
      glide = { from, motion: line.animate(frames, GLIDE) }
    },
    stop,
    dispose: (): void => {
      stop()
      place = null
      watch(null)
    }
  }
}
