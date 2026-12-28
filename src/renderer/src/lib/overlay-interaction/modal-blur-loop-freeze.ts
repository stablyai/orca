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
  const heldRates = new Map<Animation, number>()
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
    const animations = doc.getAnimations()
    const loops = animations.filter((animation) => {
      const effect = animation.effect
      return (
        animation.playbackRate !== 0 &&
        effect instanceof KeyframeEffect &&
        effect.getTiming().iterations === Infinity &&
        effect.target !== null &&
        region.contains(effect.target)
      )
    })
    // Wait for a full batch of replacements so one new spinner rarely scans every held loop.
    if (loops.length > 0 && heldRates.size + loops.length >= 2 * animations.length) {
      const canceled: Animation[] = []
      for (const animation of heldRates.keys()) {
        if ('animationName' in animation && animation.playState === 'idle') {
          canceled.push(animation)
        }
      }
      for (const animation of canceled) {
        animation.playbackRate = heldRates.get(animation)!
        heldRates.delete(animation)
      }
    }
    for (const animation of loops) {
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
    for (const [animation, rate] of heldRates) {
      animation.playbackRate = rate
      // Still playing (not cancelled or CSS-paused meanwhile): back onto the shared steps.
      if (animation.startTime !== null && isSharedClockAnimation(animation)) {
        animation.startTime = 0
      }
    }
    heldRates.clear()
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
