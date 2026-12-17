import { isSharedClockAnimation } from '@/components/ui/shared-animation-clock'

// Past the 200ms dialog enter transition, so opening a modal and quick palette trips do no animation work.
const SETTLE_MS = 250

/** Holds the endless animations of the blurred app layout still while a modal covers it: every step
 *  of one made the compositor re-filter its whole region (#67238). Playback rate instead of CSS or
 *  pause(): no element is restyled, and animation-play-state keeps working on the loops afterwards. */
export function createModalBlurLoopFreeze(doc: Document): {
  sync: (blurred: boolean) => void
  dispose: () => void
} {
  // Hiding a window cancels CSS loops and restore creates new ones under the same modal.
  let heldRates: WeakMap<Animation, number> | null = null
  let layout: Element | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let scanFrame: number | null = null

  const hold = (): void => {
    scanFrame = null
    const region = layout
    if (region === null || typeof doc.getAnimations !== 'function') {
      return
    }
    // Read everything first: a rate write dirties style and the next read would flush it.
    const loops = doc.getAnimations().filter((animation) => {
      const effect = animation.effect
      return (
        animation.playbackRate !== 0 &&
        effect instanceof KeyframeEffect &&
        effect.getTiming().iterations === Infinity &&
        effect.target !== null &&
        region.contains(effect.target)
      )
    })
    for (const animation of loops) {
      heldRates ??= new WeakMap()
      heldRates.set(animation, animation.playbackRate)
      animation.playbackRate = 0
    }
  }

  // A loop that starts under the blur (an agent begins working) is held on the next frame.
  const scheduleScan = (): void => {
    scanFrame ??= requestAnimationFrame(hold)
  }

  const start = (): void => {
    settleTimer = null
    layout = doc.querySelector('.app-layout')
    layout?.addEventListener('animationstart', scheduleScan)
    hold()
  }

  const release = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
    if (scanFrame !== null) {
      cancelAnimationFrame(scanFrame)
      scanFrame = null
    }
    layout?.removeEventListener('animationstart', scheduleScan)
    layout = null
    if (!heldRates) {
      return
    }
    for (const animation of doc.getAnimations()) {
      const rate = heldRates.get(animation)
      if (rate === undefined || animation.playState === 'idle') {
        continue
      }
      animation.playbackRate = rate
      // Still playing (not cancelled or CSS-paused meanwhile): back onto the shared steps.
      if (animation.startTime !== null && isSharedClockAnimation(animation)) {
        animation.startTime = 0
      }
    }
    heldRates = null
  }

  return {
    sync: (blurred) => {
      if (!blurred) {
        release()
      } else if (layout === null && settleTimer === null) {
        settleTimer = setTimeout(start, SETTLE_MS)
      }
    },
    dispose: release
  }
}
