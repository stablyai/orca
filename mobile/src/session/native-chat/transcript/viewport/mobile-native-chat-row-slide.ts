import { Component, useCallback, useEffect, useState, type RefObject } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { KEYBOARD_RIDE_FIT } from '../../../../components/motion/keyboard-ride-laid'
import { MOTION_ROLES } from '../../../../components/motion/motion-roles'
import {
  CONTENT_RESIZE_MS,
  cubicBezierCss,
  EASE_OUT_CSS,
  REDUCED_MOTION_FADE_MS,
  SHEET_CURVE
} from '../../../../components/motion/sheet-motion-values'
import { createMobileNativeChatLineGlide } from './mobile-native-chat-line-glide'
import { readReduceMotion } from '../../../../platform/accessibility/use-reduced-motion.web'
import {
  createMobileNativeChatFollowGlide,
  markMobileNativeChatRows
} from './mobile-native-chat-follow-glide'
import { connectMobileNativeChatScrollContact } from './mobile-native-chat-scroll-gesture'

type Timing = { duration: number; easing: string }
const SLIDE = { duration: CONTENT_RESIZE_MS, easing: cubicBezierCss(SHEET_CURVE) }
const FADE = { duration: MOTION_ROLES.contentSwap.crossfadeMs, easing: EASE_OUT_CSS }
const REDUCED_FADE = { duration: REDUCED_MOTION_FADE_MS, easing: EASE_OUT_CSS }
/** A copy of these would load again or draw blank. */
const NOT_COPIED = 'iframe,video,canvas'
/** Only a long answer holds more, and answers stay. */
const MAX_COPIED_ELEMENTS = 1_500

type Drawn = {
  top: number
  left: number
  width: number
  height: number
  copy: HTMLElement | null
  /** Under the rows, like the live line: the reply grows into its place, so it fades over that. */
  below: boolean
}
type Slide = { part: HTMLElement; from: number; to: number; enters: boolean }

export type MobileNativeChatRowSlide = {
  /** Before rows open, fold or leave: notes where each one is drawn now. */
  mark: () => void
  /** Each layout before paint: settles the list, then rows noted by `mark` slide to their places, or rise over a reply the reader follows. */
  layout: (settle: () => void) => void
  /** Runs `read` on the list as laid out, without the offsets of rows still sliding. */
  still: <T>(read: () => T) => T
  /** A finger is down, and off again. */
  touch: (down: boolean) => void
  stop: () => void
}

/** The list's rows, then the live line and waiting rows under them. */
function partsOf(box: HTMLElement): HTMLElement[] {
  const parts = Array.from(box.children)
  for (let next = box.nextElementSibling; next; next = next.nextElementSibling) {
    parts.push(next)
  }
  return parts.filter((part) => part instanceof HTMLElement)
}

function copyOf(part: HTMLElement): HTMLElement | null {
  if (
    part.getElementsByTagName('*').length > MAX_COPIED_ELEMENTS ||
    part.querySelector(NOT_COPIED)
  ) {
    return null
  }
  const copy = part.cloneNode(true)
  return copy instanceof HTMLElement ? copy : null
}

function readParts(box: HTMLElement, view: DOMRect): Map<HTMLElement, Drawn> {
  return new Map(
    partsOf(box).map((part) => {
      const { top, bottom, left, width, height } = part.getBoundingClientRect()
      const shows = height > 0 && bottom > view.top && top < view.bottom
      const copy = shows ? copyOf(part) : null
      return [
        part,
        { top: top - view.top, left, width, height, copy, below: part.parentElement !== box }
      ]
    })
  )
}

/** What each row on screen does to get from where it was to where it is, and what the rows left. */
function planOf(before: ReadonlyMap<HTMLElement, Drawn>, box: HTMLElement, view: DOMRect) {
  const parts = partsOf(box).map((part) => ({
    part,
    was: before.get(part),
    rect: part.getBoundingClientRect()
  }))
  const shiftOf = (was: Drawn, rect: DOMRect): number => {
    // A row folded from below its first line shrinks up from where the reader sees it end.
    const shrunk = was.top < 0 ? Math.max(0, was.height - rect.height) : 0
    const shift = was.top - (rect.top - view.top) + shrunk
    return Math.abs(shift) < 0.5 ? 0 : shift
  }
  const drawn = new Set(parts.map(({ part }) => part))
  const left = [...before].flatMap(([part, was]) => (drawn.has(part) ? [] : [was]))
  // Rows drawn above as the chat shortens move with the first one that was there.
  const firstKept = parts.findIndex(({ was }) => was !== undefined)
  const lead = parts[firstKept]
  const leadShift = lead?.was ? shiftOf(lead.was, lead.rect) : 0
  const slides = parts.flatMap(({ part, was, rect }, index): Slide[] => {
    if (was && was.height > rect.height + 1) {
      left.push(was)
    }
    const enters = was ? was.height === 0 : index > firstKept
    const shift = enters ? 0 : was ? shiftOf(was, rect) : leadShift
    const shows = (by: number): boolean =>
      rect.height > 0 && rect.bottom + by > view.top && rect.top + by < view.bottom
    if (!shows(0) && !shows(shift)) {
      return []
    }
    // At most a screen of travel, on the side the reader sees: the rest would only be a blur.
    const travel = Math.max(-view.height, Math.min(view.height, shift))
    const to = shows(0) ? 0 : shift - travel
    return [{ part, from: to + travel, to, enters }]
  })
  return { left, slides, moves: slides.some(({ from, to, enters }) => enters || from !== to) }
}

/** Draws rows where the reader last saw them, and fades them; `layers` holds the copies meanwhile. */
function fadeOut(
  scroller: HTMLElement,
  drawn: Drawn[],
  look: { over: boolean; timing: Timing; backgroundColor?: string },
  layers: Set<HTMLElement>
): void {
  const content = scroller.firstElementChild
  if (!content || drawn.every(({ copy }) => copy === null)) {
    return
  }
  const layer = document.createElement('div')
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none'
  const origin = content.getBoundingClientRect()
  const viewTop = scroller.getBoundingClientRect().top
  for (const { copy, top, left, width } of drawn) {
    if (copy) {
      Object.assign(copy.style, {
        position: 'absolute',
        top: `${top + viewTop - origin.top}px`,
        left: `${left - origin.left}px`,
        width: `${width}px`,
        backgroundColor: look.backgroundColor ?? ''
      })
      layer.append(copy)
    }
  }
  layer.style.zIndex = look.over ? '1' : ''
  // Always first: what follows the rows is read as part of the chat.
  content.prepend(layer)
  const fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], {
    ...look.timing,
    fill: 'forwards'
  })
  layers.add(layer)
  fade.onfinish = () => {
    layers.delete(layer)
    layer.remove()
  }
}

/**
 * Rows change place in one layout and then slide there by transform, over a fading copy of what
 * left. They carry the canvas colour meanwhile, so a moving row covers and uncovers its neighbours.
 */
function createMobileNativeChatRowSlide(deps: {
  rowBox: () => HTMLElement | null
  scroller: () => HTMLElement | null
  /** A sent message's own motion: `easing` while it owns the scroll, `placing` while it reads the rows. */
  sendPin: { easing: () => boolean; placing: () => boolean; pinnedRow: () => string | null }
  isFollowing: () => boolean
}): MobileNativeChatRowSlide {
  const glide = createMobileNativeChatFollowGlide()
  let marked: { box: HTMLElement; parts: ReadonlyMap<HTMLElement, Drawn> } | null = null
  let motions: Animation[] = []
  const layers = new Set<HTMLElement>()
  const lineGlide = createMobileNativeChatLineGlide(() => layout(() => {}))
  let slidBox: HTMLElement | null = null

  const stop = (): void => {
    motions.forEach((motion) => motion.cancel())
    motions = []
    layers.forEach((layer) => layer.remove())
    layers.clear()
  }

  const still = <T>(read: () => T, glides = glide.running()): T => {
    motions = motions.filter((motion) => motion.playState === 'running')
    const running = [...motions, ...lineGlide.running(), ...glides].map((motion) => ({
      motion,
      at: motion.currentTime
    }))
    running.forEach(({ motion }) => {
      motion.currentTime = motion.effect?.getComputedTiming().endTime ?? null
    })
    try {
      return read()
    } finally {
      running.forEach(({ motion, at }) => {
        motion.currentTime = at
      })
    }
  }

  /** True if the rows had been marked and moved. */
  const play = (scroller: HTMLElement, box: HTMLElement): boolean => {
    if (marked?.box !== box) {
      return false
    }
    stop()
    // The line slides on from where it was drawn, so its place is read without its own glide.
    lineGlide.stop()
    const { parts } = marked
    const plan = still(() => planOf(parts, box, scroller.getBoundingClientRect()))
    const { left, slides, moves } = plan
    if (!moves && left.length === 0) {
      return false
    }
    // The marks were read as drawn, so each row's own slide takes the glide over.
    glide.stop()
    slidBox = box
    const canvas = getComputedStyle(scroller).backgroundColor
    if (readReduceMotion()) {
      // The old screen dissolves over the new one, already in place.
      const old = [...parts.values()]
      fadeOut(scroller, old, { over: true, timing: REDUCED_FADE, backgroundColor: canvas }, layers)
      return true
    }
    for (const over of [false, true]) {
      const gone = left.filter(({ below }) => below === over)
      fadeOut(scroller, gone, { over, timing: FADE }, layers)
    }
    for (const { part, from, to, enters } of slides) {
      if (enters) {
        motions.push(part.animate([{ opacity: 0 }, { opacity: 1 }], FADE))
      }
      if (from !== to) {
        const frames = [from, to].map((y) => ({ transform: `translateY(${y}px)` }))
        motions.push(part.animate(frames, SLIDE))
      }
      // Its own animation, so the transform stays on the compositor.
      motions.push(part.animate([{ backgroundColor: canvas }, { backgroundColor: canvas }], SLIDE))
    }
    return true
  }

  const layout = (settle: () => void): void => {
    const [box, scroller] = [deps.rowBox(), deps.scroller()]
    glide.enter(box)
    // At the end nothing is placed by the rows, and WebKit starts a glide anew each time it is sought.
    const glides = deps.isFollowing() && !deps.sendPin.placing() ? [] : glide.running()
    const marks = still(() => {
      settle()
      const lowered = box ? new DOMMatrixReadOnly(getComputedStyle(box).transform).m42 : 0
      lineGlide.read(box, lowered)
      return box && scroller && markMobileNativeChatRows(scroller, box, lowered)
    }, glides)
    const busy = deps.sendPin.easing()
    if (busy || box !== slidBox) {
      stop()
    }
    const slid = box !== null && scroller !== null && !busy && play(scroller, box)
    const following = deps.isFollowing()
    if (!following) {
      glide.stop()
    }
    const slides = motions.some(({ playState }) => playState === 'running')
    // Both glides colour the line, so one waits for the other and gives way before it.
    // Only glide the live line while a send-pin room holds space below it; scrolled up with a bottom spacer, lineGlide would cover the spacer.
    const eases =
      !slides &&
      !busy &&
      !following &&
      deps.sendPin.pinnedRow() !== null &&
      glide.running().length === 0
    lineGlide.play(eases, () => (scroller ? getComputedStyle(scroller).backgroundColor : ''))
    glide.layout(scroller, marks, !slid && following)
  }

  return {
    mark: () => {
      const [box, scroller] = [deps.rowBox(), deps.scroller()]
      if (!box || !scroller || deps.sendPin.easing()) {
        return
      }
      const mark = { box, parts: readParts(box, scroller.getBoundingClientRect()) }
      marked = mark
      // Several layouts can follow before the next paint; after it, this place is history.
      requestAnimationFrame(() =>
        setTimeout(() => {
          if (marked === mark) {
            marked = null
          }
        })
      )
    },
    layout,
    still,
    touch: (down) => {
      if (down) {
        glide.hold()
      } else if (deps.isFollowing()) {
        glide.release()
      } else {
        glide.stop()
      }
    },
    stop: () => {
      stop()
      glide.stop()
      lineGlide.dispose()
    }
  }
}

export function useMobileNativeChatRowSlide(
  scroll: RefObject<ScrollViewInstance | null>,
  rowsBox: RefObject<HTMLElement | null>,
  sendPin: {
    easing: () => boolean
    placing: () => boolean
    pinnedRow: () => string | null
    fitRoom: (scroller: HTMLElement) => void
  },
  isFollowing: () => boolean
): MobileNativeChatRowSlide {
  const scroller = useCallback((): HTMLElement | null => {
    const node: unknown = scroll.current?.getScrollableNode()
    return node instanceof HTMLElement ? node : null
  }, [scroll])
  const [slide] = useState(() =>
    createMobileNativeChatRowSlide({
      rowBox: () => rowsBox.current,
      scroller,
      sendPin,
      isFollowing
    })
  )
  useEffect(() => {
    const node = scroller()
    const [down, up] = [() => slide.touch(true), () => slide.touch(false)]
    const contact = node && connectMobileNativeChatScrollContact(node, down, up, { capture: true })
    // The room is measured from a row, and one still sliding is not where it is laid out.
    const fit = () => {
      if (node && sendPin.placing()) {
        slide.still(() => sendPin.fitRoom(node))
      }
    }
    node?.addEventListener(KEYBOARD_RIDE_FIT, fit)
    return () => {
      contact?.dispose()
      node?.removeEventListener(KEYBOARD_RIDE_FIT, fit)
      up()
      slide.stop()
    }
  }, [scroller, sendPin, slide])
  return slide
}

/** Marks the rows before React draws a turn's end, while they are still where the reader saw them. */
export class MobileNativeChatTurnEndMark extends Component<{
  scope: string
  turnEnds: number
  mark: () => unknown
}> {
  getSnapshotBeforeUpdate(previous: { scope: string; turnEnds: number }): null {
    if (previous.scope === this.props.scope && previous.turnEnds !== this.props.turnEnds) {
      this.props.mark()
    }
    return null
  }

  componentDidUpdate(): void {}

  render(): null {
    return null
  }
}
