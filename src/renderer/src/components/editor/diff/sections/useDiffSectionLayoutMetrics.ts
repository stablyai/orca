import { useMemo } from 'react'
import { computeLineStats } from './diff-line-stats'
import {
  getDiffSectionBodyHeight,
  getLargeDiffFallbackBodyHeight,
  isIntrinsicHeightImageDiff,
  usesLargeDiffFallbackHeight
} from './diff-section-layout'
import type { DiffSection } from './diff-section-types'

export function useDiffSectionLayoutMetrics({
  section,
  sectionHeight,
  useIntrinsicBodyHeight = false
}: {
  section: DiffSection
  sectionHeight: number | undefined
  useIntrinsicBodyHeight?: boolean
}): {
  lineStats: ReturnType<typeof computeLineStats> | null
  sectionBodyHeight: number | undefined
  useIntrinsicImageHeight: boolean
  isLargeDiffLimited: boolean
} {
  const renderLimit = section.largeDiffRenderLimit
  const isLargeDiffLimited = usesLargeDiffFallbackHeight(section)
  const lineStats = useMemo(
    () =>
      section.loading || section.error || isLargeDiffLimited
        ? null
        : computeLineStats(section.originalContent, section.modifiedContent, section.status),
    [
      section.error,
      section.loading,
      section.originalContent,
      section.modifiedContent,
      section.status,
      isLargeDiffLimited
    ]
  )
  const changedLineCount = useMemo(() => {
    if (isLargeDiffLimited) {
      return undefined
    }
    if (lineStats) {
      return lineStats.added + lineStats.removed
    }
    if (section.added === undefined && section.removed === undefined) {
      return undefined
    }
    return (section.added ?? 0) + (section.removed ?? 0)
  }, [lineStats, section.added, section.removed, isLargeDiffLimited])
  // Use intrinsic height for images and rendered Markdown so virtualized rows never clip or squash.
  const useIntrinsicImageHeight =
    isIntrinsicHeightImageDiff(section.diffResult) || useIntrinsicBodyHeight
  const sectionBodyHeight = isLargeDiffLimited
    ? getLargeDiffFallbackBodyHeight()
    : getDiffSectionBodyHeight({
        measuredContentHeight: sectionHeight,
        originalContent: section.originalContent,
        modifiedContent: section.modifiedContent,
        changedLineCount,
        useIntrinsicImageHeight,
        lineCounts: renderLimit?.lineCounts ?? undefined
      })

  return { lineStats, sectionBodyHeight, useIntrinsicImageHeight, isLargeDiffLimited }
}
