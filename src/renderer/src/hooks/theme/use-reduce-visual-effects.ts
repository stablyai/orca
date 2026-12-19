import { useEffect, useLayoutEffect } from 'react'
import {
  markOverlayExitInterrupted,
  markOverlayWindowHidden
} from '@/lib/overlay-interaction/overlay-focus-ownership'
import {
  isWindowAnimationSuppressed,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { readMediaQuery, useMediaQuery } from '../use-media-query'

const REDUCED_TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)'

export function readPrefersReducedTransparency(): boolean {
  return readMediaQuery(REDUCED_TRANSPARENCY_QUERY)
}

/** One switch for main.css: the Reduce Visual Effects setting or the OS reduced-transparency preference. */
export function useReduceVisualEffects(enabled: boolean | undefined): boolean {
  const reduce = useMediaQuery(REDUCED_TRANSPARENCY_QUERY) || enabled === true

  useLayoutEffect(() => {
    const root = document.documentElement
    const sync = (): void => {
      const hidden = isWindowAnimationSuppressed()
      if (root.classList.contains('window-hidden') === hidden) {
        return
      }
      if (hidden) {
        markOverlayWindowHidden()
        settlePendingExits()
      }
      root.classList.toggle('window-hidden', hidden)
      if (!hidden) {
        finishRestoredAnimations()
      }
    }
    const unsubscribe = subscribeWindowParkVisibility(sync)
    sync()
    return () => {
      unsubscribe()
      root.classList.remove('window-hidden')
    }
  }, [])

  useEffect(() => {
    const root = document.documentElement
    if (reduce) {
      root.dataset.reduceEffects = ''
    } else {
      delete root.dataset.reduceEffects
    }
  }, [reduce])

  return reduce
}

// Chromium can defer animationcancel until the next paint, leaving Radix modal locks in place.
function settlePendingExits(): void {
  if (typeof CSSAnimation === 'undefined') {
    return
  }
  for (const animation of document.getAnimations()) {
    const effect = animation.effect
    if (
      animation instanceof CSSAnimation &&
      effect instanceof KeyframeEffect &&
      effect.target?.getAttribute('data-state') === 'closed' &&
      Number.isFinite(effect.getTiming().iterations)
    ) {
      markOverlayExitInterrupted(effect.target)
      effect.target.dispatchEvent(
        new AnimationEvent('animationcancel', { animationName: animation.animationName })
      )
    }
  }
}

// Restoring animation names restarts even completed dialog entrances. Keep only loops running.
function finishRestoredAnimations(): void {
  if (typeof CSSAnimation === 'undefined') {
    return
  }
  for (const animation of document.getAnimations()) {
    if (
      animation instanceof CSSAnimation &&
      animation.playState === 'running' &&
      animation.playbackRate > 0 &&
      Number.isFinite(animation.effect?.getComputedTiming().endTime)
    ) {
      animation.finish()
    }
  }
}
