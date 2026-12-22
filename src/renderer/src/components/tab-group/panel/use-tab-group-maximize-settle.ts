import { useLayoutEffect, useRef } from 'react'

const SETTLE_DURATION_MS = 140
const SETTLE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Soften instant split/maximize layout swaps with a short GPU-only opacity settle (no geometry reflow). */
export function useTabGroupMaximizeSettle(
  ref: React.RefObject<HTMLElement | null>,
  maximizedGroupId: string | undefined,
  enabled: boolean
): void {
  const prevRef = useRef(maximizedGroupId)
  useLayoutEffect(() => {
    const prev = prevRef.current
    prevRef.current = maximizedGroupId
    if (!enabled || prev === maximizedGroupId || prefersReducedMotion()) {
      return
    }
    const element = ref.current
    if (!element || typeof element.animate !== 'function') {
      return
    }
    const animation = element.animate([{ opacity: 0.82 }, { opacity: 1 }], {
      duration: SETTLE_DURATION_MS,
      easing: SETTLE_EASING
    })
    return () => {
      animation.cancel()
    }
  }, [enabled, maximizedGroupId, ref])
}
