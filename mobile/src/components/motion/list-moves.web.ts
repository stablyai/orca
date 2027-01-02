import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { noteRowsMoving } from '../../platform/repeat-tap.web'
import type { ListMotion } from './list-moves'
import { MOTION_ROLES } from './motion-roles'
import { cubicBezierCss, EASE_OUT_CSS, SHEET_CURVE } from './sheet-motion-values'

const MOVE = { duration: MOTION_ROLES.listChange.ms, easing: cubicBezierCss(SHEET_CURVE) }
// A new row waits until the ones it pushed down have mostly left its place.
const ARRIVE = { duration: 150, delay: 100, easing: EASE_OUT_CSS, fill: 'backwards' } as const
const ARRIVE_IN_PLACE = { duration: 150, easing: EASE_OUT_CSS }

/** Where a row is drawn, part way through a slide too: `top` from the top of what scrolls. */
type Drawn = { top: number; left: number; width: number; height: number; shown: boolean }
type Slide = { node: HTMLElement; by: number }

const isScroller = (element: Element) => /auto|scroll/.test(getComputedStyle(element).overflowY)

/** `rows` in their new order: one that was further down than the next has to pass over it. */
const passes = (rows: readonly { was: Drawn }[]) =>
  rows.some(({ was }, index) => was.top > (rows[index + 1]?.was.top ?? Infinity))

function surfaceUnder(element: Element | null): string {
  for (let at = element; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at)
    if (backgroundColor !== 'transparent' && backgroundColor !== 'rgba(0, 0, 0, 0)') {
      return backgroundColor
    }
  }
  return 'transparent'
}

// The rows are laid out at their new places at once and slid there, so a list of hundreds costs what
// its screenful does.
class PageListMotion implements ListMotion {
  private marker: HTMLElement | null = null
  private list: HTMLElement | null = null
  private scroller: Element | null = null
  private before: { rows: ReadonlyMap<HTMLElement, Drawn>; scrollTop: number } | null = null
  private readonly slides = new Map<HTMLElement, Animation[]>()
  private readonly leaving = new Set<HTMLElement>()

  constructor(private readonly inline: boolean) {}

  readonly mark = (node: unknown): void => {
    this.marker = node instanceof HTMLElement ? node : null
  }

  read(): void {
    const rows = this.measure()
    this.before = rows.size > 0 ? { rows, scrollTop: this.scroller?.scrollTop ?? 0 } : null
  }

  play(): void {
    const before = this.before?.rows
    const scrollTop = this.before?.scrollTop ?? 0
    this.before = null
    const content = this.content()
    if (!before || !content || getComputedStyle(content).visibility === 'hidden') {
      return
    }
    this.slides.forEach((animations) => animations.forEach((animation) => animation.cancel()))
    this.slides.clear()
    const after = this.measure()
    const kept = [...after].flatMap(([node, now]) => {
      const was = before.get(node)
      return was ? [{ node, was, now, moved: now.top - was.top }] : []
    })
    // One still in the page only has nothing in it now; the list may fill it again.
    const gone = [...before].filter(
      ([node, was]) => !node.isConnected && was.shown && was.height >= 1
    )
    const arrived = [...after].filter(([node, now]) => !before.has(node) && now.shown)
    const stay = kept.filter(({ was, now }) => was.shown || now.shown)
    // Another list in the same place, such as a different filter's, just shows.
    if (gone.length > 0 && arrived.length > 0 && gone.length + arrived.length > stay.length) {
      return
    }
    const scrolled = this.keepPlace(scrollTop, stay)
    const slides = stay
      .map(({ node, moved }) => ({ node, by: scrolled - moved }))
      .filter(({ by }) => Math.abs(by) >= 1)
    // Rows loaded below move nothing, so they just show.
    if (slides.length === 0 && gone.length === 0) {
      return
    }
    const still = readReduceMotion()
    if (!still) {
      noteRowsMoving(MOVE.duration)
      this.fold(content, gone, before, after, scrolled)
      this.slide(content, slides, kept)
    }
    for (const [node] of arrived) {
      node.animate([{ opacity: 0 }, { opacity: 1 }], still ? ARRIVE_IN_PLACE : ARRIVE)
    }
  }

  stop(): void {
    this.before = null
    this.leaving.forEach((node) => node.remove())
    this.leaving.clear()
  }

  /**
   * Someone reading further down keeps their place when rows come or go above it. Chromium has done so by
   * now, WebKit leaves it to the page. Returns how far the list scrolled for it.
   */
  private keepPlace(from: number, stay: readonly { was: Drawn; moved: number }[]): number {
    const { scroller } = this
    if (!scroller) {
      return 0
    }
    const seen = stay.filter(({ was }) => was.shown)
    const [first, second] = seen
    if (from > 0 && first && second && !passes(seen) && Math.abs(first.moved - second.moved) < 1) {
      const to = from + first.moved
      if (Math.abs(scroller.scrollTop - to) >= 1) {
        scroller.scrollTop = to
      }
    }
    return scroller.scrollTop - from
  }

  private slide(
    content: HTMLElement,
    slides: readonly Slide[],
    kept: readonly { was: Drawn; now: Drawn }[]
  ): void {
    const surface = passes(kept) ? surfaceUnder(content) : null
    const screen = window.innerHeight
    for (const { node, by } of slides) {
      const from = Math.max(-screen, Math.min(screen, by))
      const animations = [
        node.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], MOVE)
      ]
      if (surface) {
        const over = { backgroundColor: surface, zIndex: Math.round(Math.abs(from)) }
        animations.push(node.animate([over, over], MOVE))
      }
      this.slides.set(node, animations)
    }
  }

  /** A row that left stays drawn while the next one closes over its place. */
  private fold(
    content: HTMLElement,
    gone: readonly [HTMLElement, Drawn][],
    before: ReadonlyMap<HTMLElement, Drawn>,
    after: ReadonlyMap<HTMLElement, Drawn>,
    scrolled: number
  ): void {
    const order = [...before.keys()]
    for (const [node, was] of gone) {
      const next = order.slice(order.indexOf(node) + 1).find((row) => after.has(row))
      const from = was.top + scrolled
      const to = (next && after.get(next)?.top) ?? from
      Object.assign(node.style, {
        position: 'absolute',
        top: `${from}px`,
        left: `${was.left}px`,
        width: `${was.width}px`,
        margin: '0',
        zIndex: '-1',
        pointerEvents: 'none'
      })
      node.inert = true
      node.setAttribute('aria-hidden', 'true')
      content.append(node)
      this.leaving.add(node)
      node.animate(
        [
          { transform: 'none', clipPath: 'inset(0)', opacity: 1 },
          { transform: `translateY(${to - from}px)`, clipPath: 'inset(0 0 100%)', opacity: 0 }
        ],
        { ...MOVE, fill: 'forwards' }
      ).onfinish = () => {
        this.leaving.delete(node)
        node.remove()
      }
    }
  }

  private measure(): Map<HTMLElement, Drawn> {
    const content = this.content()
    const drawn = new Map<HTMLElement, Drawn>()
    // A hidden tab's list stays laid out on web, so bail before forcing geometry reads.
    if (!content || getComputedStyle(content).visibility === 'hidden') {
      return drawn
    }
    const origin = content.getBoundingClientRect()
    if (origin.height === 0) {
      return drawn
    }
    for (const node of content.children) {
      // Room kept for rows not drawn has nothing in it.
      if (node instanceof HTMLElement && node.firstElementChild && !this.leaving.has(node)) {
        const { top, left, width, height } = node.getBoundingClientRect()
        const shown = top + height > 0 && top < window.innerHeight
        const place = { top: top - origin.top, left: left - origin.left }
        drawn.set(node, { ...place, width, height, shown })
      }
    }
    return drawn
  }

  /** The element the rows are children of. */
  private content(): HTMLElement | null {
    if (!this.list?.isConnected) {
      const { marker } = this
      const beside = marker?.previousElementSibling
      const within = this.inline
        ? marker?.parentElement
        : [beside, ...(beside?.querySelectorAll('div') ?? [])].find((at) => at && isScroller(at))
            ?.firstElementChild
      this.list = within instanceof HTMLElement ? within : null
      // Rows in a section of a longer page leave the scroll to it.
      const around = this.list?.parentElement
      this.scroller = around && isScroller(around) ? around : null
    }
    return this.list
  }
}

export const createListMotion = (inline: boolean): ListMotion | null => new PageListMotion(inline)
