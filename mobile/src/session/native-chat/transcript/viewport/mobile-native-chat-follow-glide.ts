import { readReduceMotion } from '../../../../platform/accessibility/use-reduced-motion.web'
import { spacing } from '../../../../theme/mobile-theme'
import { createMobileNativeChatGlideSpring } from './mobile-native-chat-glide-spring'
import { underComposer } from './mobile-native-chat-send-pin'

/** More of the view than this at once is a chat catching up, not a reply growing: it cuts. */
const MAX_VIEW_SHARE = 2 / 3
/** Rows remembered from the end up, so one that is redrawn under a new key still leaves a mark. */
const MAX_MARKS = 12

type Marks = {
  box: HTMLElement
  /** Each row's top above the end of the rows, from the last row up. */
  rows: ReadonlyMap<Element, number>
  /** The end of the rows above the end of the chat. */
  under: number
  viewHeight: number
}

type MobileNativeChatFollowGlide = {
  /** Before each layout: what still glides in another chat's rows ends. */
  enter: (box: HTMLElement | null) => void
  /** After each layout: with `eases`, what grew since the last one starts from where it was drawn. */
  layout: (scroller: HTMLElement | null, marks: Marks | null, eases: boolean) => void
  /** A finger is down: the rows stay under it. */
  hold: () => void
  release: () => void
  running: () => Animation[]
  stop: () => void
}

/** Where the rows are laid out, while a glide draws them `lowered`. */
export function markMobileNativeChatRows(
  scroller: HTMLElement,
  box: HTMLElement,
  lowered: number
): Marks | null {
  const { top, bottom } = box.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  if (view.height === 0 || bottom === top) {
    return null
  }
  const rows = new Map<Element, number>()
  for (let row = box.lastElementChild; row && rows.size < MAX_MARKS;) {
    const rowTop = row.getBoundingClientRect().top
    rows.set(row, bottom - rowTop)
    row = rowTop > view.top ? row.previousElementSibling : null
  }
  const end = box.parentElement?.getBoundingClientRect().bottom ?? bottom
  return {
    box,
    rows,
    under: end - bottom + lowered,
    viewHeight: scroller.clientHeight - underComposer(scroller)
  }
}

/** How much came in under the highest row noted both times. Read from the notes: the rows may be sliding now. */
function growthOf(before: Marks, after: Marks): number {
  const kept = [...before.rows.keys()].findLast((row) => after.rows.has(row))
  return kept ? (after.rows.get(kept) ?? 0) - (before.rows.get(kept) ?? 0) : 0
}

/**
 * A reply is laid out at once, and the rows above it rise to their new place by transform. What
 * grew inside the rows comes up from behind the live line, which stays put; what grew under them
 * lifts everything.
 */
export function createMobileNativeChatFollowGlide(): MobileNativeChatFollowGlide {
  let noted: Marks | null = null
  const covers = new Set<HTMLElement>()
  const uncover = (): void => {
    covers.forEach((cover) => {
      cover.style.backgroundColor = cover.style.boxShadow = ''
    })
    covers.clear()
  }
  const cover = (scroller: HTMLElement, box: HTMLElement): void => {
    for (let next = box.nextElementSibling; next; next = next.nextElementSibling) {
      if (next instanceof HTMLElement && !next.style.backgroundColor) {
        const canvas = getComputedStyle(scroller).backgroundColor
        next.style.backgroundColor = canvas
        // Down over the chat's bottom padding too.
        next.style.boxShadow = `0 ${spacing.xl}px ${canvas}`
        covers.add(next)
      }
    }
  }
  const rows = createMobileNativeChatGlideSpring(uncover)
  const chat = createMobileNativeChatGlideSpring(() => {})
  const springs = [rows, chat]
  const stop = (): void => springs.forEach((spring) => spring.stop())

  return {
    enter: (box) => {
      if (noted && noted.box !== box) {
        noted = null
        stop()
      }
    },
    layout: (scroller, marks, eases) => {
      const before = noted
      noted = marks
      const chatBox = marks?.box.parentElement
      if (!scroller || !marks || !chatBox) {
        stop()
        return
      }
      if (document.hidden || readReduceMotion()) {
        stop()
        return
      }
      // The keyboard or the box resized the view: empty room changed, the reply did not.
      if (!before || !eases || before.viewHeight !== marks.viewHeight) {
        return
      }
      const { box } = marks
      const grown = growthOf(before, marks)
      const under = marks.under - before.under
      const furthest = Math.max(Math.abs(rows.offset() + grown), Math.abs(chat.offset() + under))
      if (furthest > scroller.clientHeight * MAX_VIEW_SHARE) {
        stop()
        return
      }
      if (Math.abs(grown) >= 0.5) {
        cover(scroller, box)
        rows.push(box, grown)
      }
      if (Math.abs(under) >= 0.5) {
        chat.push(chatBox, under)
      }
    },
    hold: () => springs.forEach((spring) => spring.hold()),
    release: () => springs.forEach((spring) => spring.release()),
    running: () => springs.flatMap((spring) => spring.running() ?? []),
    stop
  }
}
