import { runPageMotion } from '../components/motion/page-motion.web'
import { EASE_OUT_CSS, REDUCED_MOTION_FADE_MS } from '../components/motion/sheet-motion-values'
import { PUSH_EASING_CSS, PUSH_SLIDE_MS, PUSH_UNDER_DIM, PUSH_UNDER_SHIFT } from './push-motion'

// Bound suspended-screen waits so a route with no content can still arrive.
const CONTENT_WAIT_CAP_MS = 1000
const UNDER_SHIFT = `translateX(${-PUSH_UNDER_SHIFT * 100}%)`
const PUSH = { duration: PUSH_SLIDE_MS, easing: PUSH_EASING_CSS }
const FADE = { duration: REDUCED_MOTION_FADE_MS, easing: EASE_OUT_CSS }

/**
 * Slides a pushed screen in over the one under it (or a popped one off it); under Reduce Motion it
 * cross-fades in place instead. Compositor animations, so an expensive screen mount cannot stall
 * them. Returns the cancel for an interrupting move.
 */
export function runStackMotion(args: {
  kind: 'push' | 'pop'
  moving: HTMLElement | null
  under: HTMLElement | null
  reducedMotion: boolean
  onSettled: () => void
}): () => void {
  const { kind, moving, reducedMotion, onSettled } = args
  const under = reducedMotion ? null : args.under
  if (moving === null) {
    return () => {}
  }
  const push = kind === 'push'
  const slide = reducedMotion
    ? runPageMotion(moving, {
        from: { opacity: push ? 0 : 1 },
        to: { opacity: push ? 1 : 0 },
        timing: FADE,
        onSettled
      })
    : runPageMotion(moving, {
        from: { transform: push ? 'translateX(100%)' : 'translateX(0)' },
        to: { transform: push ? 'translateX(0)' : 'translateX(100%)' },
        timing: PUSH,
        onSettled
      })
  const dim = under === null ? null : appendDim(under)
  const underSlide =
    under === null
      ? null
      : runPageMotion(under, {
          from: { transform: push ? 'translateX(0)' : UNDER_SHIFT },
          to: { transform: push ? UNDER_SHIFT : 'translateX(0)' },
          timing: PUSH
        })
  const underDim =
    dim === null
      ? null
      : runPageMotion(dim, {
          from: { opacity: push ? 0 : PUSH_UNDER_DIM },
          to: { opacity: push ? PUSH_UNDER_DIM : 0 },
          timing: PUSH
        })
  const motions = [slide, underSlide, underDim]

  let observer: MutationObserver | null = null
  let cap: ReturnType<typeof setTimeout> | null = null
  // Keep a suspended chunk off-screen, with the screen under it still, until its content commits.
  if (push && moving.childElementCount === 0) {
    for (const motion of motions) {
      motion?.animation.pause()
    }
    const start = () => {
      observer?.disconnect()
      if (cap !== null) {
        clearTimeout(cap)
      }
      for (const motion of motions) {
        motion?.animation.play()
      }
    }
    observer = new MutationObserver(start)
    observer.observe(moving, { childList: true, subtree: true })
    cap = setTimeout(start, CONTENT_WAIT_CAP_MS)
  }

  return () => {
    observer?.disconnect()
    if (cap !== null) {
      clearTimeout(cap)
    }
    slide.stop()
    underSlide?.stop()
    // The dim is thrown away, so it has no position to hand on.
    underDim?.animation.cancel()
    dim?.remove()
  }
}

function appendDim(under: HTMLElement): HTMLElement {
  const dim = document.createElement('div')
  Object.assign(dim.style, {
    position: 'absolute',
    inset: '0',
    background: '#000',
    opacity: '0',
    pointerEvents: 'none'
  })
  under.appendChild(dim)
  return dim
}
