import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export type DiffScrollAnchor = {
  sourceTop: number
  targetTop: number
}

const PROGRAMMATIC_JUMP_IDLE_SETTLE_MS = 120
const PROGRAMMATIC_JUMP_MAX_DURATION_MS = 800

export type ScrollSyncSuppressor = {
  isSuppressed: () => boolean
  beginProgrammaticJump: () => void
  noteProgrammaticScrollEvent: () => void
  clear: () => void
}

/** Suppresses cross-pane scroll sync while a programmatic change jump settles across both panes. */
export function createScrollSyncSuppressor({
  now = () => Date.now(),
  setTimer = (callback, ms) => window.setTimeout(callback, ms),
  clearTimer = (id) => window.clearTimeout(id)
}: {
  now?: () => number
  setTimer?: (callback: () => void, ms: number) => number
  clearTimer?: (id: number) => void
} = {}): ScrollSyncSuppressor {
  let active = false
  let deadline = 0
  let settleTimer: number | null = null

  const cancelTimer = (): void => {
    if (settleTimer !== null) {
      clearTimer(settleTimer)
      settleTimer = null
    }
  }

  const clear = (): void => {
    active = false
    deadline = 0
    cancelTimer()
  }

  const scheduleSettle = (): void => {
    cancelTimer()
    const remaining = deadline - now()
    if (remaining <= 0) {
      clear()
      return
    }
    settleTimer = setTimer(clear, Math.min(PROGRAMMATIC_JUMP_IDLE_SETTLE_MS, remaining))
  }

  return {
    isSuppressed: () => {
      if (!active) {
        return false
      }
      if (now() >= deadline) {
        clear()
        return false
      }
      return true
    },
    beginProgrammaticJump: () => {
      active = true
      deadline = now() + PROGRAMMATIC_JUMP_MAX_DURATION_MS
      scheduleSettle()
    },
    noteProgrammaticScrollEvent: () => {
      if (!active) {
        return
      }
      scheduleSettle()
    },
    clear
  }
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
    if (anchor.sourceTop <= 0 || anchor.sourceTop >= sourceMaxScroll) {
      continue
    }
    const clampedTarget = Math.max(0, Math.min(targetMaxScroll, anchor.targetTop))
    const prev = points.at(-1)
    if (prev && anchor.sourceTop > prev.sourceTop && clampedTarget >= prev.targetTop) {
      points.push({ sourceTop: anchor.sourceTop, targetTop: clampedTarget })
    }
  }
  points.push({ sourceTop: sourceMaxScroll, targetTop: targetMaxScroll })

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
}): { suppressSyncForJump: () => void } {
  const syncingFromRef = useRef<'left' | 'right' | null>(null)
  const releaseFrameRef = useRef<number | null>(null)
  const [suppressor] = useState(() => createScrollSyncSuppressor())

  const suppressSyncForJump = useCallback(() => {
    suppressor.beginProgrammaticJump()
  }, [suppressor])

  useEffect(() => {
    if (!enabled) {
      suppressor.clear()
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
      if (suppressor.isSuppressed()) {
        suppressor.noteProgrammaticScrollEvent()
        return
      }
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
    const onUserScrollInput = (): void => suppressor.clear()

    left.addEventListener('scroll', onLeftScroll, { passive: true })
    right.addEventListener('scroll', onRightScroll, { passive: true })
    left.addEventListener('wheel', onUserScrollInput, { passive: true })
    right.addEventListener('wheel', onUserScrollInput, { passive: true })
    left.addEventListener('pointerdown', onUserScrollInput, { passive: true })
    right.addEventListener('pointerdown', onUserScrollInput, { passive: true })
    left.addEventListener('touchstart', onUserScrollInput, { passive: true })
    right.addEventListener('touchstart', onUserScrollInput, { passive: true })
    return () => {
      left.removeEventListener('scroll', onLeftScroll)
      right.removeEventListener('scroll', onRightScroll)
      left.removeEventListener('wheel', onUserScrollInput)
      right.removeEventListener('wheel', onUserScrollInput)
      left.removeEventListener('pointerdown', onUserScrollInput)
      right.removeEventListener('pointerdown', onUserScrollInput)
      left.removeEventListener('touchstart', onUserScrollInput)
      right.removeEventListener('touchstart', onUserScrollInput)
      if (releaseFrameRef.current !== null) {
        window.cancelAnimationFrame(releaseFrameRef.current)
        releaseFrameRef.current = null
      }
      syncingFromRef.current = null
      suppressor.clear()
    }
  }, [enabled, leftRef, rightRef, suppressor])

  return { suppressSyncForJump }
}
