import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

type ProjectRowSizes = {
  available: number
  gap: number
  fixed: number
  smallest: number
  projects: Record<string, number>
}

/** The first `count` projects. A selected project that misses out takes the last place. */
export function shownProjectIds(
  rankedIds: readonly string[],
  count: number,
  selectedId: string | null
): string[] {
  const shown = rankedIds.slice(0, count)
  return selectedId && !shown.includes(selectedId)
    ? [...shown.slice(0, Math.max(0, count - 1)), selectedId]
    : shown
}

/** How many projects fit beside Chat and More. */
export function fittingProjectCount(
  sizes: ProjectRowSizes,
  rankedIds: readonly string[],
  selectedId: string | null
): number {
  for (let count = rankedIds.length; count > 1; count -= 1) {
    const used = shownProjectIds(rankedIds, count, selectedId).reduce(
      (sum, id) => sum + sizes.gap + (sizes.projects[id] ?? sizes.smallest),
      sizes.fixed
    )
    if (used <= sizes.available) {
      return count
    }
  }
  return 1
}

/** Widths from a hidden copy of the row at its natural size. */
export function useProjectRowSizes(contentKey: string): {
  rowRef: RefObject<HTMLFieldSetElement | null>
  sizerRef: RefObject<HTMLDivElement | null>
  sizes: ProjectRowSizes | null
} {
  const rowRef = useRef<HTMLFieldSetElement>(null)
  const sizerRef = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState<ProjectRowSizes | null>(null)

  useLayoutEffect(() => {
    const row = rowRef.current
    const sizer = sizerRef.current
    if (!row || !sizer) {
      return undefined
    }
    const measure = (): void => {
      const available = row.getBoundingClientRect().width
      if (available === 0) {
        setSizes(null)
        return
      }
      const gap = Number.parseFloat(getComputedStyle(sizer).columnGap) || 0
      const measured = (role: string) =>
        Array.from(sizer.querySelectorAll<HTMLElement>(`[data-sizer="${role}"]`), (node) => ({
          id: node.dataset.sizerId ?? '',
          width: Math.ceil(node.getBoundingClientRect().width)
        }))
      const next = {
        available,
        gap,
        fixed: measured('fixed').reduce((sum, { width }) => sum + width + gap, 0) - gap,
        smallest: measured('smallest')[0]?.width ?? 0,
        projects: Object.fromEntries(measured('project').map(({ id, width }) => [id, width]))
      }
      setSizes((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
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

  return { rowRef, sizerRef, sizes }
}
