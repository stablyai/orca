import { useEffect, useRef, type RefObject } from 'react'

export type DiffScrollAnchor = {
  sourceTop: number
  targetTop: number
}

/** Map a pane scroll offset across matched block anchors via piecewise-linear interpolation. */
export function computeSyncedScrollTop({
  sourceScrollTop,
  sourceMaxScroll,
  targetMaxScroll,
  anchors
}: {
  sourceScrollTop: number
  sourceMaxScroll: number
  targetMaxScroll: number
  anchors: readonly DiffScrollAnchor[]
}): number {
  if (targetMaxScroll <= 0 || sourceScrollTop <= 0) {
    return 0
  }
  if (sourceMaxScroll <= 0) {
    return 0
  }
  if (sourceScrollTop >= sourceMaxScroll) {
    return targetMaxScroll
  }

  const points: DiffScrollAnchor[] = [{ sourceTop: 0, targetTop: 0 }]
  for (const anchor of anchors) {
    const clampedSource = Math.max(0, Math.min(sourceMaxScroll, anchor.sourceTop))
    const clampedTarget = Math.max(0, Math.min(targetMaxScroll, anchor.targetTop))
    const prev = points.at(-1)
    if (prev && clampedSource > prev.sourceTop && clampedTarget >= prev.targetTop) {
      points.push({ sourceTop: clampedSource, targetTop: clampedTarget })
    }
  }
  const last = points.at(-1)
  if (last && last.sourceTop < sourceMaxScroll) {
    points.push({ sourceTop: sourceMaxScroll, targetTop: targetMaxScroll })
  }

  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]
    const end = points[i + 1]
    if (sourceScrollTop >= start.sourceTop && sourceScrollTop <= end.sourceTop) {
      const span = end.sourceTop - start.sourceTop
      const ratio = span > 0 ? (sourceScrollTop - start.sourceTop) / span : 0
      return Math.round(start.targetTop + ratio * (end.targetTop - start.targetTop))
    }
  }

  return Math.round((sourceScrollTop / sourceMaxScroll) * targetMaxScroll)
}

function measureAnchorOffsetTop(container: HTMLElement, element: HTMLElement): number {
  return (
    element.getBoundingClientRect().top -
    container.getBoundingClientRect().top +
    container.scrollTop
  )
}

function collectSharedScrollAnchors(source: HTMLElement, target: HTMLElement): DiffScrollAnchor[] {
  const targetById = new Map<string, HTMLElement>()
  for (const el of target.querySelectorAll<HTMLElement>('[data-diff-row-id]')) {
    const id = el.dataset.diffRowId
    if (id) {
      targetById.set(id, el)
    }
  }
  const anchors: DiffScrollAnchor[] = []
  for (const sourceEl of source.querySelectorAll<HTMLElement>('[data-diff-row-id]')) {
    const id = sourceEl.dataset.diffRowId
    if (!id) {
      continue
    }
    const targetEl = targetById.get(id)
    if (!targetEl) {
      continue
    }
    anchors.push({
      sourceTop: measureAnchorOffsetTop(source, sourceEl),
      targetTop: measureAnchorOffsetTop(target, targetEl)
    })
  }
  return anchors
}

export function useSyncedDiffPaneScroll({
  leftRef,
  rightRef,
  enabled
}: {
  leftRef: RefObject<HTMLDivElement | null>
  rightRef: RefObject<HTMLDivElement | null>
  enabled: boolean
}): void {
  const syncingFromRef = useRef<'left' | 'right' | null>(null)
  const releaseFrameRef = useRef<number | null>(null)

  useEffect(() => {
    if (!enabled) {
      return
    }
    const left = leftRef.current
    const right = rightRef.current
    if (!left || !right) {
      return
    }

    const scheduleRelease = (): void => {
      if (releaseFrameRef.current !== null) {
        window.cancelAnimationFrame(releaseFrameRef.current)
      }
      releaseFrameRef.current = window.requestAnimationFrame(() => {
        releaseFrameRef.current = null
        syncingFromRef.current = null
      })
    }

    const sync = (side: 'left' | 'right'): void => {
      if (syncingFromRef.current && syncingFromRef.current !== side) {
        return
      }
      const source = side === 'left' ? left : right
      const target = side === 'left' ? right : left
      const sourceMax = source.scrollHeight - source.clientHeight
      const targetMax = target.scrollHeight - target.clientHeight
      const anchors = collectSharedScrollAnchors(source, target)
      const nextTop = computeSyncedScrollTop({
        sourceScrollTop: source.scrollTop,
        sourceMaxScroll: sourceMax,
        targetMaxScroll: targetMax,
        anchors
      })
      if (Math.abs(target.scrollTop - nextTop) >= 1) {
        syncingFromRef.current = side
        target.scrollTop = nextTop
        scheduleRelease()
      }
    }

    const onLeftScroll = (): void => sync('left')
    const onRightScroll = (): void => sync('right')

    left.addEventListener('scroll', onLeftScroll, { passive: true })
    right.addEventListener('scroll', onRightScroll, { passive: true })
    return () => {
      left.removeEventListener('scroll', onLeftScroll)
      right.removeEventListener('scroll', onRightScroll)
      if (releaseFrameRef.current !== null) {
        window.cancelAnimationFrame(releaseFrameRef.current)
        releaseFrameRef.current = null
      }
      syncingFromRef.current = null
    }
  }, [enabled, leftRef, rightRef])
}
