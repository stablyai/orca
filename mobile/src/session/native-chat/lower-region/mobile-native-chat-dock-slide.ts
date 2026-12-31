import { MOTION_ROLES } from '../../../components/motion/motion-roles'
import {
  CONTENT_RESIZE_MS,
  cubicBezierCss,
  EASE_OUT_CSS,
  REDUCED_MOTION_FADE_MS,
  SHEET_CURVE
} from '../../../components/motion/sheet-motion-values'
import { readReduceMotion } from '../../../platform/accessibility/use-reduced-motion.web'

const SLIDE = { duration: CONTENT_RESIZE_MS, easing: cubicBezierCss(SHEET_CURVE) }
const FADE = { duration: MOTION_ROLES.contentSwap.crossfadeMs, easing: EASE_OUT_CSS }
const FADE_OUT = { duration: REDUCED_MOTION_FADE_MS, easing: EASE_OUT_CSS }
/** A part comes out from behind the rounded top of the one under it, not from the gap above it. */
const TUCK = 28
/** Room for a card's own shadow. */
const SHADOW = 24
const SCROLLED_TO = 'data-scrolled-to'

type Part = {
  top: number
  left: number
  width: number
  height: number
  opacity: string
  copy: Node
}
type Dock = { body: HTMLElement; view: HTMLElement; content: HTMLElement }
export type MobileNativeChatDockMark = {
  edge: number
  parts: ReadonlyMap<HTMLElement, Part>
  /** The jump button and edge fades, by where they were. */
  floats: ReadonlyMap<Element, number>
  scroller: Node | null
}

/** The transcript before the layer and the dock's scroll box after it, by their place in the column. */
function dockOf(layer: HTMLElement): Dock | null {
  const body = layer.parentElement?.firstElementChild
  const view = layer.nextElementSibling
  const content = view?.firstElementChild?.firstElementChild
  return body instanceof HTMLElement &&
    body !== layer &&
    view instanceof HTMLElement &&
    view.clientHeight > 0 &&
    content instanceof HTMLElement
    ? { body, view, content }
    : null
}

const partsOf = ({ content }: Dock): HTMLElement[] =>
  Array.from(content.children).filter(
    (part): part is HTMLElement => part instanceof HTMLElement && part.offsetHeight > 0
  )

function copyOf(part: HTMLElement): Node {
  const copy = part.cloneNode(true)
  const copied = copy instanceof HTMLElement ? copy.getElementsByTagName('*') : []
  Array.from(part.getElementsByTagName('*'), ({ scrollTop }, at) => {
    if (scrollTop > 0) {
      copied[at]?.setAttribute(SCROLLED_TO, String(scrollTop))
    }
  })
  return copy
}

function partAt(part: HTMLElement, copy: Node): Part {
  const { top, left, width, height } = part.getBoundingClientRect()
  return { top, left, width, height, opacity: getComputedStyle(part).opacity, copy }
}

const moves = (from: number, to: number): Keyframe[] =>
  [from, to].map((y) => ({ transform: `translateY(${y}px)` }))

/**
 * What sits over the composer (a prompt card, the queue) comes and goes in one layout. Its parts
 * then slide up from the dock's old edge or down to its new one by transform, with the transcript.
 */
export function createMobileNativeChatDockSlide(markRows: () => unknown) {
  let motions: Animation[] = []
  /** How far below its place the dock's edge started, and the motion that brings it there. */
  let rise: { from: number; motion: Animation } | null = null
  let leaving: HTMLElement[] = []
  let undo: (() => void)[] = []

  const stop = (): void => {
    motions.forEach((motion) => motion.cancel())
    motions = []
    rise = null
    leaving = []
    undo.forEach((step) => step())
    undo = []
  }

  const play = (element: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) => {
    const motion = element.animate(frames, timing)
    motions.push(motion)
    return motion
  }

  /** Draws a part as it was, under the dock, going down `by` and no lower than `floor`. */
  const drawLeaving = (
    layer: HTMLElement,
    { copy, opacity, ...was }: Part,
    floor: number,
    by: number
  ) => {
    if (!(copy instanceof HTMLElement)) {
      return
    }
    const clip = document.createElement('div')
    clip.inert = true
    // The layer stands on the dock's edge, so what leaves rides the keyboard with it.
    const at = layer.getBoundingClientRect()
    Object.assign(clip.style, {
      position: 'absolute',
      overflow: 'hidden',
      top: `${was.top - at.top}px`,
      left: `${was.left - at.left}px`,
      width: `${was.width}px`,
      height: `${floor - was.top}px`
    })
    Object.assign(copy.style, {
      margin: '0',
      maxHeight: 'none',
      height: `${was.height}px`,
      width: '100%'
    })
    clip.append(copy)
    layer.append(clip)
    leaving.push(copy)
    undo.push(() => clip.remove())
    copy.querySelectorAll(`[${SCROLLED_TO}]`).forEach((node) => {
      node.scrollTop = Number(node.getAttribute(SCROLLED_TO))
    })
    const slides = by > 0
    // Solid while it covers the rows it uncovers, so their words never mix.
    const fade = slides ? { ...FADE, delay: SLIDE.duration - FADE.duration } : FADE_OUT
    play(copy, [{ opacity }, { opacity: 0 }], { ...fade, fill: 'both' })
    if (slides) {
      play(copy, moves(0, by), { ...SLIDE, fill: 'forwards' })
    }
  }

  const slideIn = (part: HTMLElement, from: number, tucks: boolean): void => {
    play(part, moves(from, 0), SLIDE)
    if (tucks) {
      const frames = [from, 0].map((y) => ({
        clipPath: `inset(${-SHADOW}px ${-SHADOW}px ${y - TUCK}px ${-SHADOW}px)`
      }))
      play(part, frames, SLIDE)
    }
  }

  /** Keeps the rows drawn down to the dock's old edge while it rises over them. */
  const extendRows = (scroller: Node | null, by: number): void => {
    // Under glass the rows already run on beneath the dock, by a padding of their own.
    if (scroller instanceof HTMLElement && !scroller.style.paddingBottom) {
      const { marginBottom, paddingBottom } = scroller.style
      Object.assign(scroller.style, { marginBottom: `${-by}px`, paddingBottom: `${by}px` })
      undo.push(() => Object.assign(scroller.style, { marginBottom, paddingBottom }))
    }
  }

  return {
    /** Before the dock changes: notes what it draws, and where. */
    mark(layer: HTMLElement): MobileNativeChatDockMark | null {
      const dock = dockOf(layer)
      if (!dock) {
        return null
      }
      const risen = rise?.motion.effect?.getComputedTiming().progress ?? 1
      const rows = markRows()
      const scroller = rows instanceof Node ? rows : null
      return {
        edge: dock.view.getBoundingClientRect().top + (rise?.from ?? 0) * (1 - risen),
        // What is still on its way out goes on from where it is.
        parts: new Map([
          ...partsOf(dock).map((part) => [part, partAt(part, copyOf(part))] as const),
          ...leaving.map((copy) => [copy, partAt(copy, copy)] as const)
        ]),
        floats: new Map(
          Array.from(dock.body.children)
            .filter((part) => !part.contains(scroller))
            .map((part) => [part, part.getBoundingClientRect().top])
        ),
        scroller
      }
    },
    /** After it: what came, went or moved goes from there to its place. */
    slide(layer: HTMLElement, { edge, parts, floats, scroller }: MobileNativeChatDockMark): void {
      stop()
      const dock = dockOf(layer)
      if (!dock) {
        return
      }
      const still = readReduceMotion()
      const view = dock.view.getBoundingClientRect()
      /** How far the dock's edge goes up; negative, down. */
      const grows = still ? 0 : edge - view.top
      const drawn = partsOf(dock)
      for (const part of drawn) {
        const { top, bottom, height } = part.getBoundingClientRect()
        const was = parts.get(part)
        const aboveOther = view.bottom - bottom >= 1
        if (!was) {
          play(part, [{ opacity: 0 }, { opacity: 1 }], FADE)
          if (grows > 0) {
            slideIn(part, grows, aboveOther)
            // No taps until it is where the reader sees it.
            play(part, [{ pointerEvents: 'none' }, { pointerEvents: 'none' }], SLIDE)
          }
          continue
        }
        const { height: wasHeight } = was
        const from = was.top - top
        const shrinks = wasHeight > height + 1
        if (shrinks) {
          // Behind the shorter part, which takes its place from the start.
          drawLeaving(layer, was, was.top + wasHeight, -grows)
        }
        // Its top follows the dock's edge up; going down, a shorter part keeps its bottom.
        const shift = shrinks && from < 0 ? from + wasHeight - height : from
        if (!still && Math.abs(shift) >= 0.5) {
          slideIn(part, shift, aboveOther && height > wasHeight + 1)
        }
      }
      for (const [part, was] of parts) {
        if (!drawn.includes(part)) {
          drawLeaving(layer, was, Math.min(was.top + was.height + TUCK, view.bottom), -grows)
        }
      }
      if (Math.abs(grows) >= 0.5) {
        // A part still on its way up would lengthen the dock's scroll.
        dock.content.style.overflow = 'hidden'
        undo.push(() => {
          dock.content.style.overflow = ''
        })
        if (grows > 0) {
          extendRows(scroller, grows)
        }
        for (const [part, top] of floats) {
          const from = top - part.getBoundingClientRect().top
          if (Math.abs(from) >= 0.5) {
            play(part, moves(from, 0), SLIDE)
          }
        }
      }
      if (motions.length > 0) {
        const motion = play(layer, [{ opacity: 1 }, { opacity: 1 }], SLIDE)
        motion.onfinish = stop
        rise = { from: grows, motion }
      }
    },
    stop
  }
}
