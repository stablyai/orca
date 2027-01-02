import { useMemo } from 'react'
import { getDiffSectionLineStats } from './diff-line-stats'
import {
  getDiffSectionBodyHeight,
  getLargeDiffFallbackBodyHeight,
  hasPdfDiffPreview,
  isIntrinsicHeightImageDiff,
  usesLargeDiffFallbackHeight
} from './diff-section-layout'
import type { DiffSection } from './diff-section-types'

export function useDiffSectionLayoutMetrics({
  section,
  sectionHeight
}: {
  section: DiffSection
  sectionHeight: number | undefined
}): {
  lineStats: ReturnType<typeof getDiffSectionLineStats>
  sectionBodyHeight: number | undefined
  useIntrinsicImageHeight: boolean
  isLargeDiffLimited: boolean
} {
  const renderLimit = section.largeDiffRenderLimit
  const isLargeDiffLimited = usesLargeDiffFallbackHeight(section)
  const { added, area, error, loading, modifiedContent, originalContent, removed, status } = section
  // Why: a file too large to read has empty placeholder bodies; counting them would replace Git's numstat with 0/0.
  const skipTextEstimate =
    isLargeDiffLimited ||
    (section.diffResult?.kind === 'binary' && section.diffResult.tooLarge === true)
  // Counting reads every line, so depend on its inputs, not the often-replaced section object.
  const lineStats = useMemo(
    () =>
      getDiffSectionLineStats(
        { added, area, error, loading, modifiedContent, originalContent, removed, status },
        skipTextEstimate
      ),
    [
      added,
      area,
      error,
      loading,
      modifiedContent,
      originalContent,
      removed,
      status,
      skipTextEstimate
    ]
  )
  // Use intrinsic image height because line-count fallback would squash screenshots in combined diffs.
  const useIntrinsicImageHeight = isIntrinsicHeightImageDiff(section.diffResult)
  const sectionBodyHeight = isLargeDiffLimited
    ? getLargeDiffFallbackBodyHeight()
    : getDiffSectionBodyHeight({
        measuredContentHeight: sectionHeight,
        originalContent,
        modifiedContent,
        changedLineCount: lineStats ? lineStats.added + lineStats.removed : undefined,
        useIntrinsicImageHeight,
        hasPdfPreview: hasPdfDiffPreview(section.diffResult),
        lineCounts: renderLimit?.lineCounts ?? undefined
      })

  return { lineStats, sectionBodyHeight, useIntrinsicImageHeight, isLargeDiffLimited }
}
