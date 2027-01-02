import { useEffect, useMemo, useState, type RefObject } from 'react'

/** Double rAF commits collapsed styles before entering so height/opacity transitions can interpolate. */
function afterCollapsedPaint(onPainted: () => void): () => void {
  let enteredFrame: number | null = null
  const enterFrame = window.requestAnimationFrame(() => {
    enteredFrame = window.requestAnimationFrame(onPainted)
  })
  return () => {
    window.cancelAnimationFrame(enterFrame)
    if (enteredFrame !== null) {
      window.cancelAnimationFrame(enteredFrame)
    }
  }
}

/** Opens the terminal section and brings it into view; returns whether it has entered. */
export function useInlineTerminalEntrance(
  sectionRef: RefObject<HTMLElement | null>,
  autoScrollIntoView: boolean
): boolean {
  const prefersReducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    []
  )
  // Reduced-motion users start entered; others need a collapsed first paint for interpolation.
  const [entered, setEntered] = useState(prefersReducedMotion)

  useEffect(() => {
    if (autoScrollIntoView && prefersReducedMotion) {
      const scrollFrame = window.requestAnimationFrame(() => {
        sectionRef.current?.scrollIntoView({ behavior: 'auto', block: 'center' })
      })
      return () => window.cancelAnimationFrame(scrollFrame)
    }
    return afterCollapsedPaint(() => setEntered(true))
  }, [autoScrollIntoView, prefersReducedMotion, sectionRef])

  // Wait for height to settle before one smooth scroll; per-frame geometry tracking would visibly step.
  useEffect(() => {
    if (!autoScrollIntoView || !entered || prefersReducedMotion) {
      return
    }
    const section = sectionRef.current
    if (!section) {
      return
    }
    const scrollTimer = window.setTimeout(() => {
      section.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 500)
    return () => window.clearTimeout(scrollTimer)
  }, [autoScrollIntoView, entered, prefersReducedMotion, sectionRef])

  return entered
}
