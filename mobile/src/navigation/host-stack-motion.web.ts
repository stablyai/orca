import {
  pageMotionTiming,
  runPageMotion,
  takeOverPageMotion,
  type PageMotionTiming
} from '../components/motion/page-motion.web'
import { EASE_OUT_CSS, REDUCED_MOTION_FADE_MS } from '../components/motion/sheet-motion-values'
import {
  PUSH_EASING_CSS,
  PUSH_SLIDE_MS,
  PUSH_UNDER_DIM,
  PUSH_UNDER_SHIFT,
  swipeSettle
} from './push-motion'

// Bound suspended-screen waits so a route with no content can still arrive.
const CONTENT_WAIT_CAP_MS = 1000
const UNDER_SHIFT = `translateX(${-PUSH_UNDER_SHIFT * 100}%)`
const PUSH = { duration: PUSH_SLIDE_MS, easing: PUSH_EASING_CSS }
const FADE = { duration: REDUCED_MOTION_FADE_MS, easing: EASE_OUT_CSS }
// Release speed cap, in fractions of the distance left per second: near the end that distance is almost nothing.
const MAX_RELEASE_SPEED = 20

/** A pop the finger is driving: the top screen `progress` (0 to 1) of `width` off, moving at `velocity` px/s. */
export type StackDrag = {
  readonly progress: number
  readonly velocity: number
  readonly width: number
}

/** The screens a finger-driven pop moves, the dim over the one beneath, and the cover that keeps taps off both. */
export type StackDragScreens = {
  readonly moving: HTMLElement
  readonly under: HTMLElement
  readonly dim: HTMLElement
  readonly shield: HTMLElement
}

// The push's own frames at any point along it, so a drag and the motion it hands over to agree.
function dragFrame(progress: number) {
  return {
    moving: `translateX(${progress * 100}%)`,
    under: `translateX(${-PUSH_UNDER_SHIFT * (1 - progress) * 100}%)`,
    dim: PUSH_UNDER_DIM * (1 - progress)
  }
}

// Critically damped from the finger's speed, as a released sheet or row settles; never past the end.
function releaseTiming(speed: number, distance: number): PageMotionTiming {
  const velocity = Math.min(Math.max(speed / Math.max(distance, 1), 0), MAX_RELEASE_SPEED)
  return pageMotionTiming({ spring: swipeSettle(velocity) })
}

// Readies the one beneath, still hidden behind the top screen, by style, not a render: re-rendering
// the stack stalled the drag's first frames. Taps still land until the finger moves the screen.
export function startStackDrag(moving: HTMLElement, under: HTMLElement): StackDragScreens {
  takeOverPageMotion(moving)
  takeOverPageMotion(under)
  under.style.visibility = 'visible'
  under.style.contentVisibility = 'visible'
  under.style.opacity = '1'
  moving.style.willChange = 'transform'
  under.style.willChange = 'transform'
  const shield = document.createElement('div')
  Object.assign(shield.style, { position: 'absolute', inset: '0', zIndex: '1' })
  const screens = { moving, under, dim: appendDim(under), shield }
  const rest = dragFrame(0)
  under.style.transform = rest.under
  screens.dim.style.opacity = String(rest.dim)
  return screens
}

/** Plain style writes, one per step of the finger, so nothing waits on a frame. */
export function placeStackDrag(screens: StackDragScreens, progress: number): void {
  if (!screens.shield.isConnected) {
    screens.moving.parentElement?.appendChild(screens.shield)
  }
  const frame = dragFrame(progress)
  screens.moving.style.transform = frame.moving
  screens.under.style.transform = frame.under
  screens.dim.style.opacity = String(frame.dim)
}

/** Hands the screens back to the stack: nothing inline left behind, no dim or cover. */
export function endStackDrag(screens: StackDragScreens): void {
  screens.moving.style.removeProperty('transform')
  screens.under.style.removeProperty('transform')
  screens.under.style.removeProperty('visibility')
  screens.under.style.removeProperty('content-visibility')
  screens.under.style.removeProperty('opacity')
  screens.moving.style.removeProperty('will-change')
  screens.under.style.removeProperty('will-change')
  screens.dim.remove()
  screens.shield.remove()
}

/**
 * The finger let go short of Back: the screens settle back from where it left them, then hide.
 * The returned finish hands the screen beneath its position only when a pop is about to show it.
 */
export function settleStackDrag(
  screens: StackDragScreens,
  drag: StackDrag,
  onDone: () => void
): (handOnUnder?: boolean) => void {
  const from = dragFrame(drag.progress)
  const timing = releaseTiming(-drag.velocity, drag.progress * drag.width)
  const motions: ReturnType<typeof runPageMotion>[] = []
  let done = false
  // The top screen takes taps again at once; the one beneath stays covered until it hides.
  screens.under.appendChild(screens.shield)
  // One task, so the screen beneath hides as the motions let go and nothing shows at rest.
  const finish = (handOnUnder = true) => {
    if (done) {
      return
    }
    done = true
    endStackDrag(screens)
    // stop, not cancel: a settle cut short hands its position to the motion that cut it.
    for (const motion of motions) {
      motion.stop()
    }
    if (!handOnUnder) {
      takeOverPageMotion(screens.under)
    }
    onDone()
  }
  motions.push(
    runPageMotion(screens.moving, {
      from: { transform: from.moving },
      to: { transform: 'translateX(0)' },
      timing,
      onSettled: () => finish()
    }),
    runPageMotion(screens.under, {
      from: { transform: from.under },
      to: { transform: UNDER_SHIFT },
      timing
    }),
    runPageMotion(screens.dim, {
      from: { opacity: from.dim },
      to: { opacity: PUSH_UNDER_DIM },
      timing
    })
  )
  return finish
}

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
  /** A pop the finger let go of: it carries on from there at the finger's speed. */
  release?: StackDrag
  onSettled: () => void
}): () => void {
  const { kind, moving, reducedMotion, onSettled } = args
  const under = reducedMotion ? null : args.under
  if (moving === null) {
    return () => {}
  }
  const push = kind === 'push'
  const release = push || reducedMotion ? undefined : args.release
  const from = release === undefined ? null : dragFrame(release.progress)
  const timing =
    release === undefined
      ? PUSH
      : releaseTiming(release.velocity, (1 - release.progress) * release.width)
  const slide = reducedMotion
    ? runPageMotion(moving, {
        from: { opacity: push ? 0 : 1 },
        to: { opacity: push ? 1 : 0 },
        timing: FADE,
        onSettled
      })
    : runPageMotion(moving, {
        from: { transform: from?.moving ?? (push ? 'translateX(100%)' : 'translateX(0)') },
        to: { transform: push ? 'translateX(0)' : 'translateX(100%)' },
        timing,
        onSettled
      })
  const dim = under === null ? null : appendDim(under)
  const underSlide =
    under === null
      ? null
      : runPageMotion(under, {
          from: { transform: from?.under ?? (push ? 'translateX(0)' : UNDER_SHIFT) },
          to: { transform: push ? UNDER_SHIFT : 'translateX(0)' },
          timing
        })
  const underDim =
    dim === null
      ? null
      : runPageMotion(dim, {
          from: { opacity: from?.dim ?? (push ? 0 : PUSH_UNDER_DIM) },
          to: { opacity: push ? PUSH_UNDER_DIM : 0 },
          timing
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
