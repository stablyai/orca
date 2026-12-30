import { AGENT_CURSOR_GLYPH_PATH } from './agent-cursor-glyph'
import { CURSOR_REST_HEADING_DEG, type CursorPoint } from './agent-cursor-path'

export type AgentCursorController = {
  /** Moves to a point in layer px; `onArrived(sequence)` fires once it has landed. */
  moveTo: (target: CursorPoint, sequence: number) => void
  /** Plays the press ring at the mapped press target (or the cursor's current tip). */
  press: (target?: CursorPoint) => void
  /** Whether any press ring animation is still playing inside `layer`. */
  hasActivePressRings: () => boolean
  /** Fades in or out without moving. Hidden cursors snap to their next target. */
  setVisible: (visible: boolean) => void
  /** Hides the glyph immediately on activity change so the next activity never inherits the old spot. */
  reset: () => void
  destroy: () => void
}

export type AgentCursorOptions = {
  onArrived: (sequence: number) => void
  reducedMotion: () => boolean
  onHidden?: () => void
  onPressRingsSettled?: () => void
}

const PRESS_RING_MS = 450
const HIDDEN_SCALE = 0.4
const HIDDEN_BLUR_PX = 5

const round3 = (value: number): number => Math.round(value * 1000) / 1000

// The glyph's tip sits on the element origin; the outline keeps it legible on any page.
const AGENT_CURSOR_SVG = `<svg width="22" height="24" viewBox="0 0 22 24" aria-hidden="true" focusable="false" style="position:absolute;left:-3px;top:-2px;overflow:visible"><path d="${AGENT_CURSOR_GLYPH_PATH}" fill="var(--browser-agent-cursor-fill)" stroke="var(--browser-agent-cursor-outline)" stroke-width="1.5" stroke-linejoin="round"/></svg>`

export function createCursorElement(layer: HTMLElement): {
  cursor: HTMLDivElement
  glyph: HTMLDivElement
} {
  const cursor = document.createElement('div')
  cursor.className = 'browser-agent-cursor'
  cursor.setAttribute('data-testid', 'browser-agent-cursor')
  const glyph = document.createElement('div')
  glyph.className = 'browser-agent-cursor-glyph'
  glyph.innerHTML = AGENT_CURSOR_SVG
  cursor.appendChild(glyph)
  layer.appendChild(cursor)
  return { cursor, glyph }
}

/** A ring that grows out of the tip and fades, once per press; returns a cancel handle. */
export function playPressRing(
  layer: HTMLElement,
  point: CursorPoint,
  reducedMotion: boolean,
  onSettled?: () => void
): () => void {
  const ring = document.createElement('div')
  ring.className = 'browser-agent-cursor-ring'
  ring.style.translate = `${point.x}px ${point.y}px`
  layer.appendChild(ring)
  let settled = false
  let animation: Animation | null = null
  const settle = (notify: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    ring.remove()
    if (notify) {
      onSettled?.()
    }
  }
  if (typeof ring.animate !== 'function') {
    settle(true)
    return () => {}
  }
  const keyframes = reducedMotion
    ? [{ opacity: 0.6 }, { opacity: 0 }]
    : [
        { opacity: 0.6, scale: '0.35' },
        { opacity: 0, scale: '1.6' }
      ]
  animation = ring.animate(keyframes, {
    duration: PRESS_RING_MS,
    easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)'
  })
  animation.onfinish = () => settle(true)
  animation.oncancel = () => settle(true)
  return () => {
    settle(false)
    animation?.cancel()
  }
}

/** Tracks active press-ring animations inside `layer` so layer removal waits for actual animation end. */
export function createPressRingTracker(
  layer: HTMLElement,
  onSettled?: () => void
): {
  play: (point: CursorPoint, reducedMotion: boolean) => void
  hasActive: () => boolean
  clear: () => void
  destroy: () => void
} {
  const activeCancels = new Set<() => void>()
  let disposed = false
  const clear = (): void => {
    for (const cancel of Array.from(activeCancels)) {
      cancel()
    }
    activeCancels.clear()
  }
  return {
    play: (point, reducedMotion) => {
      if (disposed) {
        return
      }
      let ringDone = false
      let cancelRing = (): void => {}
      const onRingDone = (): void => {
        ringDone = true
        activeCancels.delete(cancelRing)
        if (!disposed && activeCancels.size === 0) {
          onSettled?.()
        }
      }
      cancelRing = playPressRing(layer, point, reducedMotion, onRingDone)
      if (!disposed && !ringDone) {
        activeCancels.add(cancelRing)
      }
    },
    hasActive: () => activeCancels.size > 0,
    clear,
    destroy: () => {
      disposed = true
      clear()
    }
  }
}

/** Fades in from a smaller, blurred cursor; squashes across the travel axis; turns to its heading. */
export function writeCursorFrame(
  cursor: HTMLElement,
  frame: {
    point: CursorPoint
    headingDeg: number
    stretch: number
    squash: number
    squashAxisDeg: number
    shown: number
  }
): void {
  const scale = HIDDEN_SCALE + (1 - HIDDEN_SCALE) * frame.shown
  const blur = HIDDEN_BLUR_PX * (1 - frame.shown)
  const parts = [`translate3d(${round3(frame.point.x)}px, ${round3(frame.point.y)}px, 0)`]
  if (Math.abs(frame.squash - 1) > 0.001) {
    parts.push(
      `rotate(${round3(frame.squashAxisDeg)}deg)`,
      `scale(1, ${round3(frame.squash)})`,
      `rotate(${round3(-frame.squashAxisDeg)}deg)`
    )
  }
  // Turn the glyph to point straight up, scale across its heading, then aim it.
  parts.push(
    `rotate(${round3(frame.headingDeg)}deg)`,
    `scale(${round3(frame.stretch * scale)}, ${round3(scale)})`,
    `rotate(${-CURSOR_REST_HEADING_DEG}deg)`
  )
  cursor.style.transform = parts.join(' ')
  cursor.style.opacity = `${round3(frame.shown)}`
  cursor.style.filter = blur > 0.01 ? `blur(${round3(blur)}px)` : ''
}
