import { useEffect, useLayoutEffect } from 'react'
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

// Removing animation:none restarts even completed dialog entrances. Keep only loops running.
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
