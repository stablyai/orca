import { useCallback, useState } from 'react'
import {
  findMobileDiffReviewInitialIndex,
  type MobileDiffReviewInitialTarget
} from './mobile-diff-review-positioning'
import type { MobileDiffReviewQueueItem } from './mobile-diff-review-queue'
import {
  moveMobileDiffReviewSelection,
  NO_MOBILE_DIFF_REVIEW_SELECTION,
  resolveMobileDiffReviewSelection,
  selectMobileDiffReviewIndex,
  type MobileDiffReviewSelection
} from './mobile-diff-review-selection'

/** The open file in the section's queue, held by key across reloads; starts on the tapped file. */
export function useMobileDiffReviewSelection(
  filteredQueue: readonly MobileDiffReviewQueueItem[],
  initialTarget: MobileDiffReviewInitialTarget | null,
  /** False while the queue is only what the phone knew before the review's reads: a file it lacks may still come. */
  isQueueRead: boolean,
  /** Called when the reader moves to another file, not when a reload replaces the open one. */
  onPick: () => void
) {
  const [selection, setSelection] = useState<MobileDiffReviewSelection>(
    NO_MOBILE_DIFF_REVIEW_SELECTION
  )
  // Seed the tapped file in the render the queue first exists, so no other file is ever current or read.
  const initialTargetKey = initialTarget ? `${initialTarget.area}\0${initialTarget.filePath}` : ''
  const [seededTargetKey, setSeededTargetKey] = useState<string | null>(null)
  let held = selection
  if (filteredQueue.length > 0 && seededTargetKey !== initialTargetKey) {
    const index = findMobileDiffReviewInitialIndex(filteredQueue, initialTarget)
    held = selectMobileDiffReviewIndex(filteredQueue, index)
    if (index !== -1 || isQueueRead) {
      setSeededTargetKey(initialTargetKey)
      setSelection(held)
    }
  }
  const currentIndex = resolveMobileDiffReviewSelection(filteredQueue, held)
  const currentItem = filteredQueue[currentIndex] ?? null
  // Remember the file actually showing and where it sits, including the one that replaced a file that left.
  if (currentItem && (currentItem.key !== held.key || currentIndex !== held.index)) {
    setSelection({ key: currentItem.key, index: currentIndex })
  }
  const currentKey = currentItem?.key ?? null
  const picking = useCallback(
    (key: string | null) => {
      if (key !== null && key !== currentKey) {
        onPick()
      }
    },
    [currentKey, onPick]
  )
  const selectIndex = useCallback(
    (index: number) => {
      const next = selectMobileDiffReviewIndex(filteredQueue, index)
      picking(next.key)
      setSelection(next)
    },
    [filteredQueue, picking]
  )
  const selectKey = useCallback(
    (key: string) => {
      picking(key)
      setSelection((prev) => ({ key, index: prev.index }))
    },
    [picking]
  )
  const moveSelection = useCallback(
    (direction: 'next' | 'previous') => {
      const shown = { key: currentKey, index: currentIndex }
      picking(moveMobileDiffReviewSelection(filteredQueue, shown, direction).key)
      setSelection((prev) => moveMobileDiffReviewSelection(filteredQueue, prev, direction))
    },
    [currentIndex, currentKey, filteredQueue, picking]
  )

  return { currentIndex, currentItem, selectIndex, selectKey, moveSelection }
}
