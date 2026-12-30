import type { GitStagingArea as MobileGitStagingArea } from '../../../../../src/shared/git/status/git-status-types'
import {
  createMobileDiffReviewFileKey,
  type MobileDiffReviewQueueItem,
  type MobileDiffReviewSection
} from './mobile-diff-review-queue'

export type MobileDiffReviewTargetArea = MobileGitStagingArea | 'branch' | 'commit'

export type MobileDiffReviewInitialTarget = {
  filePath: string
  area: MobileDiffReviewTargetArea
}

const VALID_TARGET_AREAS = new Set<MobileDiffReviewTargetArea>([
  'unstaged',
  'untracked',
  'staged',
  'branch',
  'commit'
])

/** The Changes section a tapped file belongs to, which is the queue the screen walks. */
export function scopeForTargetArea(area: MobileDiffReviewTargetArea): MobileDiffReviewSection {
  return area === 'staged' || area === 'branch' || area === 'commit' ? area : 'unstaged'
}

export function normalizeReviewAreaParam(value: string): MobileDiffReviewTargetArea | null {
  return VALID_TARGET_AREAS.has(value as MobileDiffReviewTargetArea)
    ? (value as MobileDiffReviewTargetArea)
    : null
}

export function reviewInitialTargetKey(
  target: MobileDiffReviewInitialTarget,
  oldPath?: string
): string {
  return createMobileDiffReviewFileKey(
    scopeForTargetArea(target.area),
    target.area,
    target.filePath,
    oldPath
  )
}

/** The tapped file's place in the queue; -1 when it left, so no other file opens in its place. */
export function findMobileDiffReviewInitialIndex(
  queue: readonly MobileDiffReviewQueueItem[],
  target: MobileDiffReviewInitialTarget | null
): number {
  if (!target || queue.length === 0) {
    return 0
  }
  const exactIndex = queue.findIndex(
    (item) =>
      item.area === target.area &&
      item.filePath === target.filePath &&
      item.key === reviewInitialTargetKey(target, item.oldPath)
  )
  if (exactIndex !== -1) {
    return exactIndex
  }
  return queue.findIndex(
    (item) =>
      item.area === target.area &&
      item.oldPath === target.filePath &&
      item.key === reviewInitialTargetKey({ ...target, filePath: item.filePath }, item.oldPath)
  )
}
