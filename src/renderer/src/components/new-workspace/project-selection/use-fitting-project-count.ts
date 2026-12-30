import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

type ProjectFit = { count: number; stacked: boolean }

/** How many projects fit beside Chat and More, from a hidden copy of the row at its natural width. */
export function useFittingProjectCount(contentKey: string): {
  rowRef: RefObject<HTMLFieldSetElement | null>
  sizerRef: RefObject<HTMLDivElement | null>
  fit: ProjectFit | null
} {
  const rowRef = useRef<HTMLFieldSetElement>(null)
  const sizerRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<ProjectFit | null>(null)

  useLayoutEffect(() => {
    const row = rowRef.current
    const sizer = sizerRef.current
    if (!row || !sizer) {
      return undefined
    }
    const measure = (): void => {
      const available = row.getBoundingClientRect().width
      if (available === 0) {
        setFit(null)
        return
      }
      const gap = Number.parseFloat(getComputedStyle(sizer).columnGap) || 0
      const widths = (role: string): number[] =>
        Array.from(sizer.querySelectorAll(`[data-sizer="${role}"]`), (node) =>
          Math.ceil(node.getBoundingClientRect().width)
        )
      const fixed = widths('fixed').reduce((sum, width) => sum + width + gap, 0) - gap
      let used = fixed
      let count = 0
      for (const width of widths('project')) {
        used += width + gap
        if (used > available) {
          break
        }
        count += 1
      }
      const stacked = fixed + gap + (widths('smallest')[0] ?? 0) > available
      const next = { count: Math.max(1, count), stacked }
      setFit((current) =>
        current?.count === next.count && current.stacked === next.stacked ? current : next
      )
    }
    let frameId: number | null = null
    // Deferred so a resize caused by this update can't trip the ResizeObserver loop limit.
    const observer = new ResizeObserver(() => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
      frameId = requestAnimationFrame(() => {
        frameId = null
        measure()
      })
    })
    measure()
    observer.observe(row)
    observer.observe(sizer)
    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
      observer.disconnect()
    }
  }, [contentKey])

  return { rowRef, sizerRef, fit }
}
