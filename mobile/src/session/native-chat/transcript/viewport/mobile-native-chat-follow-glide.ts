import { readReduceMotion } from '../../../../platform/accessibility/use-reduced-motion.web'
import { spacing } from '../../../../theme/mobile-theme'

/** Critically damped, in 1/s: a line is home in about 200 ms, and a stream of them rises evenly. */
const STIFFNESS = 26
const GLIDE_MS = 320
const SAMPLES = 20
/** More of the view than this at once is a chat catching up, not a reply growing: it cuts. */
const MAX_VIEW_SHARE = 2 / 3
/** Rows remembered from the end up, so one that is redrawn under a new key still leaves a mark. */
const MAX_MARKS = 12

type Motion = { offset: number; velocity: number }
type Marks = {
  box: HTMLElement
  /** Each row's top above the end of the rows, from the last row up. */
  rows: ReadonlyMap<Element, number>
  /** The end of the rows above the end of the chat. */
  under: number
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

/** One spring on one element. A retarget goes on from where it is, at the speed it has. */
function createSpring(onRest: () => void) {
  let node: HTMLElement | null = null
  let motion: Animation | null = null
  let from: Motion = { offset: 0, velocity: 0 }
  let held = false

  const at = (ms: number): Motion => {
    const t = ms / 1000
    const rise = from.velocity + STIFFNESS * from.offset
    const decay = Math.exp(-STIFFNESS * t)
    return {
      offset: (from.offset + rise * t) * decay,
      velocity: (rise - STIFFNESS * (from.offset + rise * t)) * decay
    }
  }
  /** Where the compositor has it now, which a long script does not hold back. */
  const elapsed = (playing: Animation): number =>
    held || playing.startTime === null
      ? Number(playing.currentTime)
      : performance.now() - Number(playing.startTime)
  const now = (): Motion => {
    const ms = motion ? elapsed(motion) : GLIDE_MS
    return ms < GLIDE_MS ? at(ms) : { offset: 0, velocity: 0 }
  }
  const stop = (): void => {
    if (motion) {
      motion.cancel()
      motion = null
      onRest()
    }
  }
  const start = (element: HTMLElement, next: Motion): void => {
    const last = motion
    node = element
    from = next
    const frames = Array.from({ length: SAMPLES }, (_, i) => ({
      transform: `translateY(${at((i / SAMPLES) * GLIDE_MS).offset}px)`
    }))
    const playing = element.animate([...frames, { transform: 'translateY(0px)' }], {
      duration: GLIDE_MS,
      fill: 'backwards'
    })
    // A finish already queued by the motion this one replaces must not end it.
    playing.onfinish = () => {
      if (motion === playing) {
        stop()
      }
    }
    if (held) {
      playing.pause()
    } else {
      // Not the frame's start: the script since then would be cut off the glide.
      playing.startTime = performance.now()
    }
    motion = playing
    last?.cancel()
  }
  return {
    offset: () => now().offset,
    push: (element: HTMLElement, by: number): void => {
      const { offset, velocity } = now()
      start(element, { offset: offset + by, velocity: held ? 0 : velocity })
    },
    hold: (): void => {
      const ms = motion && elapsed(motion)
      held = true
      if (motion && ms !== null) {
        motion.pause()
        motion.currentTime = Math.min(ms, GLIDE_MS)
      }
    },
    release: (): void => {
      const { offset } = now()
      held = false
      if (motion && node) {
        start(node, { offset, velocity: 0 })
      }
    },
    running: () => motion,
    stop
  }
}

/** Where the rows are laid out, also while a glide draws them lower. */
export function markMobileNativeChatRows(scroller: HTMLElement, box: HTMLElement): Marks | null {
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
  const lowered = new DOMMatrixReadOnly(getComputedStyle(box).transform).m42
  return { box, rows, under: end - bottom + lowered }
}

/** How much came in under the highest noted row still drawn. */
function growthOf({ box, rows }: Marks): number {
  const kept = [...rows].findLast(([row]) => row.parentElement === box)
  return kept
    ? box.getBoundingClientRect().bottom - kept[0].getBoundingClientRect().top - kept[1]
    : 0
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
  const rows = createSpring(uncover)
  const chat = createSpring(() => {})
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
      if (!before || !eases) {
        return
      }
      const { box } = marks
      const grown = growthOf(before)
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
