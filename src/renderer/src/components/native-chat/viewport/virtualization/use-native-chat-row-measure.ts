import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { measureElement, type Virtualizer } from '@tanstack/react-virtual'
import { observeOffscreenRow } from '@/lib/window-activity/offscreen-animation-pause'

// React 19 throws #185 at >50 nested SyncLane commits across the whole root; cap ref-triggered
// synchronous resizes well below that and drain any remainder in a fresh macrotask.
const MAX_SYNC_REF_MEASURE_COMMITS = 16

let syncBurstCommits = 0
let commitGeneration = 0
let resetScheduled = false

function resetSyncBurst(): void {
  syncBurstCommits = 0
  commitGeneration += 1
  resetScheduled = false
}

function scheduleBurstReset(): void {
  if (resetScheduled) {
    return
  }
  resetScheduled = true
  queueMicrotask(resetSyncBurst)
}

function createDeferredMeasureQueue<
  TScrollElement extends Element | Window,
  TItemElement extends Element
>(virtualizer: Virtualizer<TScrollElement, TItemElement>) {
  let deferred: Set<TItemElement> | null = null
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  const enqueue = (element: TItemElement): void => {
    if (deferred === null) {
      deferred = new Set()
    }
    deferred.add(element)
    if (flushTimer === null) {
      flushTimer = setTimeout(() => {
        flushTimer = null
        syncBurstCommits = 0
        commitGeneration += 1
        if (deferred === null) {
          return
        }
        const pending = Array.from(deferred)
        deferred.clear()
        for (const node of pending) {
          if (node.isConnected) {
            virtualizer.measureElement(node)
          }
        }
      }, 0)
    }
  }

  const remove = (element: TItemElement): void => {
    deferred?.delete(element)
  }

  const dispose = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    deferred?.clear()
  }

  return { enqueue, remove, dispose }
}

/**
 * Wraps a virtualizer measureElement ref callback so rapid mount-time resize cascades cannot
 * exceed React 19's root-global nested-update limit (#185) while keeping normal renders synchronous.
 */
export function useBoundedVirtualizerRowMeasure<
  TScrollElement extends Element | Window,
  TItemElement extends Element
>(
  virtualizer: Virtualizer<TScrollElement, TItemElement>
): (element: TItemElement | null) => void | (() => void) {
  const queue = useMemo(() => createDeferredMeasureQueue(virtualizer), [virtualizer])
  const lastCommitGenRef = useRef(-1)
  const layoutRanForGenRef = useRef(-1)

  useLayoutEffect(() => {
    if (lastCommitGenRef.current === commitGeneration) {
      layoutRanForGenRef.current = commitGeneration
    }
  })

  useLayoutEffect(() => () => queue.dispose(), [queue])

  return useCallback(
    (element: TItemElement | null) => {
      if (element === null) {
        virtualizer.measureElement(null)
        return undefined
      }
      if (syncBurstCommits === 0 || layoutRanForGenRef.current === commitGeneration) {
        commitGeneration += 1
        syncBurstCommits += 1
        scheduleBurstReset()
      }
      lastCommitGenRef.current = commitGeneration
      if (syncBurstCommits > MAX_SYNC_REF_MEASURE_COMMITS) {
        queue.enqueue(element)
        return () => {
          queue.remove(element)
          virtualizer.measureElement(null)
        }
      }
      virtualizer.measureElement(element)
      return () => {
        queue.remove(element)
        virtualizer.measureElement(null)
      }
    },
    [queue, virtualizer]
  )
}

/**
 * Row ref for the transcript virtualizer. Overscan rows sit outside the scroller's clip, so their loops
 * would still draw every frame; a hidden (display: none) transcript runs no animations, so its rows are
 * unobserved until the tab becomes visible again.
 */
export function useNativeChatRowMeasure(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  isVisible: boolean
): React.RefCallback<HTMLDivElement> {
  const boundedMeasure = useBoundedVirtualizerRowMeasure(virtualizer)
  const rowObservations = useRef(new Map<HTMLDivElement, (() => void) | null>())
  const isVisibleRef = useRef(isVisible)
  useLayoutEffect(() => {
    isVisibleRef.current = isVisible
    const observations = rowObservations.current
    if (isVisible) {
      for (const [element, disconnect] of observations) {
        if (!disconnect) {
          observations.set(element, observeOffscreenRow(element))
        }
      }
      return
    }
    for (const [element, disconnect] of observations) {
      disconnect?.()
      observations.set(element, null)
    }
  }, [isVisible])

  return useCallback(
    (element: HTMLDivElement | null) => {
      const cleanupMeasure = boundedMeasure(element)
      if (element === null) {
        return cleanupMeasure
      }
      const observations = rowObservations.current
      observations.set(element, isVisibleRef.current ? observeOffscreenRow(element) : null)
      return () => {
        observations.get(element)?.()
        observations.delete(element)
        cleanupMeasure?.()
      }
    },
    [boundedMeasure]
  )
}

/** Keeps exact fractional CSS pixel heights for both ResizeObserver and ref-mount reads (Windows fractional DPI). */
export function measureExactRowElementHeight<
  TScrollElement extends Element | Window,
  TItemElement extends Element
>(
  element: TItemElement,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<TScrollElement, TItemElement>
): number {
  if (instance.options.useCachedMeasurements) {
    return measureElement(element, entry, instance)
  }
  const box = entry?.borderBoxSize?.[0]
  if (box) {
    return box.blockSize
  }
  if (!entry) {
    const index = instance.indexFromElement(element)
    const key = instance.options.getItemKey(index)
    const cachedSize = instance.itemSizeCache.get(key)
    if (cachedSize !== undefined) {
      return cachedSize
    }
    const rectHeight = element.getBoundingClientRect().height
    if (rectHeight > 0) {
      // Undo ancestor scale transforms (e.g. popover zoom-in-[0.985]) so ref-mount matches ResizeObserver.
      const scroller = instance.scrollElement
      if (scroller instanceof HTMLElement) {
        const scrollerOffsetHeight = scroller.offsetHeight
        if (scrollerOffsetHeight > 0) {
          const scrollerRectHeight = scroller.getBoundingClientRect().height
          if (scrollerRectHeight > 0 && Math.abs(scrollerRectHeight - scrollerOffsetHeight) > 1) {
            return rectHeight / (scrollerRectHeight / scrollerOffsetHeight)
          }
        }
      }
      return rectHeight
    }
  }
  return measureElement(element, entry, instance)
}
