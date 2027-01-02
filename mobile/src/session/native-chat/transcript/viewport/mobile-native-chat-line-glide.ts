import { readReduceMotion } from '../../../../platform/accessibility/use-reduced-motion.web'
import { createMobileNativeChatGlideSpring } from './mobile-native-chat-glide-spring'

export const MOBILE_NATIVE_CHAT_LIVE_LINE_ID = 'native-chat-live-line'

type LinePlace = {
  line: HTMLElement
  row: Element
  /** The line's top under the last row's. */
  under: number
  /** Room between the last row and the line. */
  gap: number
  /** How far it went down since the last layout, against the rows: a scroll moves both. */
  moved: number
}

/** Under a pinned message the reply grows into empty room and pushes the live line down it: the line
 *  glides there instead of stepping, and what grew shows only above it, as it passes. */
export function createMobileNativeChatLineGlide(onRowsResize: () => void) {
  let place: LinePlace | null = null
  let covering: HTMLElement | null = null
  const uncover = (): void => {
    if (covering) {
      covering.style.backgroundColor = covering.style.boxShadow = covering.style.clipPath = ''
      covering = null
    }
  }
  const spring = createMobileNativeChatGlideSpring(uncover)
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
  /** The line hides the words it has yet to pass, and keeps its room from the ones it has. */
  const cover = ({ line, gap }: LinePlace, canvas: string): void => {
    const ahead = Math.max(0, -spring.offset())
    if (covering !== line) {
      uncover()
      covering = line
    }
    line.style.backgroundColor = canvas
    line.style.boxShadow = `0 0 0 ${Math.max(ahead, gap)}px ${canvas}`
    line.style.clipPath = `inset(${-gap}px 0 ${-ahead}px)`
  }

  return {
    running: (): Animation[] => [spring.running() ?? []].flat(),
    /** Notes where the line is laid out; only the rows may be drawn `lowered` meanwhile. */
    read: (box: HTMLElement | null, lowered: number): void => {
      const before = place
      const row = box?.lastElementChild
      let line = box?.nextElementSibling
      while (line && line.getAttribute('data-testid') !== MOBILE_NATIVE_CHAT_LIVE_LINE_ID) {
        line = line.nextElementSibling
      }
      watch(line ? box : null)
      if (!row || !(line instanceof HTMLElement)) {
        place = null
        return
      }
      const { top } = line.getBoundingClientRect()
      const last = row.getBoundingClientRect()
      const under = top + lowered - last.top
      const gap = Math.max(0, top + lowered - last.bottom)
      const known = before?.line === line && before.row.parentElement === box ? before : null
      const moved = known ? top + lowered - known.row.getBoundingClientRect().top - known.under : 0
      place = { line, row, under, gap, moved }
    },
    /** After each layout: `eases` unless the line keeps still or another motion already moves it. */
    play: (eases: boolean, canvas: () => string): void => {
      if (!place || !eases || readReduceMotion()) {
        spring.stop()
        return
      }
      if (Math.abs(place.moved) >= 0.5) {
        spring.push(place.line, -place.moved)
        cover(place, canvas())
      }
    },
    stop: spring.stop,
    dispose: (): void => {
      spring.stop()
      place = null
      watch(null)
    }
  }
}
