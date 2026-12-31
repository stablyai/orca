import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { triggerSelection } from '../../platform/haptics/haptics'
import { GLASS_ON } from './glass-surface'
import { createLensMotion } from './lens-motion'
import { createLensPainter, lensRefs, type LensNodes } from './lens-paint.web'

type LensArgs = {
  selected: number
  bleed: number
  padding: number
  disabled: boolean
  chases: boolean
  onPick: (index: number) => void
}

const DRAG_SLOP_PX = 6
/** A drag past either end gives this much. */
const OVERDRAG_PX = 7
/** …and draws the bar along by this much. */
const PULL_PX = 5
/** A pick that did not change the selection (it opened something) sends the pill home. */
const UNPICKED_MS = 450

// A busy phone still finishes a glide on time; only a pause longer than this is skipped.
const MAX_STEP_S = 0.12

export function useLens(args: LensArgs) {
  const latest = useRef(args)
  const [lifted, setLifted] = useState(false)
  const [lens] = useState(() => createLens(latest, setLifted))
  useLayoutEffect(() => {
    latest.current = args
    lens.select()
  })
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- listen returns its own cleanup.
  useEffect(() => lens.listen(), [lens])
  return { refs: lens.refs, lifted }
}

/** The bar is drawn swollen while held; item boxes are in its own size. */
function placeInRow(row: HTMLElement, event: PointerEvent): number {
  const box = row.getBoundingClientRect()
  return ((event.clientX - box.left) / box.width) * row.offsetWidth
}

function nearestItem(items: readonly HTMLElement[], x: number): number {
  const middles = items.map((item) => item.offsetLeft + item.offsetWidth / 2)
  return middles.reduce(
    (best, middle, i) => (Math.abs(middle - x) < Math.abs((middles[best] ?? 0) - x) ? i : best),
    0
  )
}

/** A pill dragged to `left` in a row with `room` for it: past an end it gives a little and pulls the bar along. */
function overEnds(left: number, room: number): { x: number; pull: number } {
  const past = left < 0 ? left : left > room ? left - room : 0
  const ease = (most: number, over: number): number =>
    Math.sign(past) * most * (1 - Math.exp(-Math.abs(past) / over))
  return { x: Math.min(Math.max(left, 0), room) + ease(OVERDRAG_PX, 40), pull: ease(PULL_PX, 60) }
}

function itemBox(
  item: HTMLElement | undefined,
  bleed: number
): { x: number; width: number } | null {
  return item ? { x: item.offsetLeft - bleed, width: item.offsetWidth + 2 * bleed } : null
}

function swallow(event: Event): void {
  event.preventDefault()
  event.stopPropagation()
}

function bindPointer(
  row: HTMLElement,
  on: {
    down: (event: PointerEvent) => void
    move: (event: PointerEvent) => void
    up: (event: PointerEvent) => void
    click: (event: MouseEvent) => void
  }
): () => void {
  row.style.touchAction = 'pan-y'
  row.style.userSelect = 'none'
  row.style.setProperty('-webkit-user-select', 'none')
  row.addEventListener('pointerdown', on.down)
  row.addEventListener('pointermove', on.move)
  // On the window: a mouse can let go anywhere.
  window.addEventListener('pointerup', on.up)
  window.addEventListener('pointercancel', on.up)
  row.addEventListener('click', on.click, { capture: true })
  return () => {
    row.removeEventListener('pointerdown', on.down)
    row.removeEventListener('pointermove', on.move)
    window.removeEventListener('pointerup', on.up)
    window.removeEventListener('pointercancel', on.up)
    row.removeEventListener('click', on.click, { capture: true })
  }
}

function createLens(latest: { current: LensArgs }, setLifted: (lifted: boolean) => void) {
  const nodes: LensNodes = {}
  const motion = createLensMotion()
  let frame: number | null = null
  let last = 0
  let heading = -2
  let lifted = false

  const items = (): HTMLElement[] => [
    ...(nodes.row?.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]') ?? [])
  ]
  const boxOf = (index: number) => itemBox(items()[index], latest.current.bleed)
  let watched: HTMLElement[] = []
  /** The row changed size while the lens was up or moving. */
  let stale = false
  const place = (): void => {
    const box = boxOf(heading)
    stale = frame !== null || lifted
    if (box && !stale) {
      motion.place(box)
      draw(motion.pose())
    }
  }
  const refit = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
  /** Follows the items as well as the row: a label can widen one while the row stays the same. */
  const watch = (): void => {
    const now = items()
    if (now.length !== watched.length || now.some((item, index) => item !== watched[index])) {
      refit?.disconnect()
      watched = now
      for (const node of nodes.row ? [nodes.row, ...now] : now) {
        refit?.observe(node)
      }
    }
  }
  const plays = () => GLASS_ON && !readReduceMotion()

  const { fit, draw, setPull } = createLensPainter(nodes, () => latest.current.padding)

  const tick = (now: number): void => {
    // A busy page skips frames; the glide goes on from where it was, never leaping.
    const moving = motion.advance(Math.min((now - last) / 1000, MAX_STEP_S))
    last = now
    const pose = motion.pose()
    draw(pose)
    const next = pose.lift > 0.01
    if (next !== lifted) {
      lifted = next
      setLifted(next)
    }
    frame = moving ? requestAnimationFrame(tick) : null
    if (stale) {
      place()
    }
  }
  const run = (): void => {
    if (frame === null) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  const goTo = (index: number): void => {
    const box = boxOf(index)
    if (!box) {
      return
    }
    heading = index
    if (plays()) {
      fit(box.width)
      motion.glide(box)
      run()
    } else {
      motion.place(box)
      draw(motion.pose())
    }
  }

  const refs = lensRefs(nodes)

  const select = (): void => {
    const { selected } = latest.current
    watch()
    if (nodes.pill) {
      nodes.pill.style.visibility = selected < 0 ? 'hidden' : 'visible'
    }
    if (selected === heading || selected < 0) {
      return
    }
    if (heading === -2) {
      const box = boxOf(selected)
      if (box) {
        heading = selected
        motion.place(box)
        draw(motion.pose())
      }
      return
    }
    goTo(selected)
  }

  const listen = (): (() => void) => {
    const { row, bar } = nodes
    if (!row || !bar) {
      return () => {}
    }
    watch()
    let start: { id: number; x: number; y: number } | null = null
    let dragging = false
    let swallowClick = false
    /** The item under the finger, to tick as it changes. */
    let over = -1
    let home: ReturnType<typeof setTimeout> | undefined
    const at = (event: PointerEvent): number => placeInRow(row, event)
    const nearest = (x: number): number => nearestItem(items(), x)
    const carry = (x: number): void => {
      const index = nearest(x)
      const box = boxOf(index)
      if (!box) {
        return
      }
      if (index !== over) {
        over = index
        triggerSelection()
      }
      const under = overEnds(x - box.width / 2, row.offsetWidth - box.width)
      setPull(under.pull)
      motion.hold({ x: under.x, width: box.width })
      run()
    }
    const down = (event: PointerEvent): void => {
      swallowClick = false
      const { disabled, selected } = latest.current
      if (!event.isPrimary || disabled || !plays() || event.button > 0) {
        return
      }
      start = { id: event.pointerId, x: event.clientX, y: event.clientY }
      const touched = nearest(at(event))
      const box = boxOf(touched)
      over = touched
      setPull(0)
      if (box && (touched === selected || latest.current.chases)) {
        fit(box.width)
        motion.hold(box)
        run()
      }
    }
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== start?.id) {
        return
      }
      if (!dragging) {
        const across = Math.abs(event.clientX - start.x)
        if (across < DRAG_SLOP_PX || across < Math.abs(event.clientY - start.y)) {
          return
        }
        dragging = true
        row.setPointerCapture(event.pointerId)
        fit(boxOf(nearest(at(event)))?.width ?? 0)
      }
      carry(at(event))
    }
    const up = (event: PointerEvent): void => {
      if (event.pointerId !== start?.id) {
        return
      }
      start = null
      const { selected, onPick } = latest.current
      const index = nearest(at(event))
      const inside = event.target instanceof Node && row.contains(event.target)
      const picks = event.type === 'pointerup' && inside && !latest.current.disabled
      goTo(picks ? index : selected)
      if (!picks && selected < 0) {
        motion.release()
        run()
      }
      if (dragging) {
        dragging = false
        swallowClick = true
        if (picks && index !== selected) {
          onPick(index)
        }
      }
      clearTimeout(home)
      home = setTimeout(() => {
        if (latest.current.selected !== heading) {
          goTo(latest.current.selected)
        }
      }, UNPICKED_MS)
    }
    // The drag already chose; the click after it must not press the item under the finger.
    const click = (event: MouseEvent): void => {
      if (swallowClick) {
        swallowClick = false
        swallow(event)
      }
    }
    const unbind = bindPointer(row, { down, move, up, click })
    return () => {
      clearTimeout(home)
      refit?.disconnect()
      watched = []
      if (frame !== null) {
        cancelAnimationFrame(frame)
        frame = null
      }
      unbind()
    }
  }
  return { refs, select, listen }
}
