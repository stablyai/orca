import { forEachLine } from '../../model-lifetime/buffer-text/text-line-offsets'
import type { DiffSection } from './diff-section-types'

type DiffSectionLineStatsInput = Pick<
  DiffSection,
  | 'added'
  | 'area'
  | 'error'
  | 'loading'
  | 'modifiedContent'
  | 'originalContent'
  | 'removed'
  | 'status'
>

export function getDiffSectionLineStats(
  section: DiffSectionLineStatsInput,
  isLargeDiffLimited: boolean
): ReturnType<typeof computeLineStats> {
  const { added, removed } = section
  // Why: only diffs pinned to commits (PR, branch, commit) have counts that match the loaded contents.
  if (typeof added === 'number' && typeof removed === 'number' && section.area === undefined) {
    return { added, removed }
  }

  if (!section.loading && !section.error && !isLargeDiffLimited) {
    const estimate = computeLineStats(
      section.originalContent,
      section.modifiedContent,
      section.status
    )
    if (estimate) {
      return estimate
    }
  }

  return added === undefined && removed === undefined
    ? null
    : { added: added ?? 0, removed: removed ?? 0 }
}

/** Approximate added/removed counts by matching line multiplicities, without computing an ordered diff. */
export function computeLineStats(
  original: string,
  modified: string,
  status: string
): { added: number; removed: number } | null {
  // Avoid large render-time split allocations that would block the UI.
  if (original.length + modified.length > 500_000) {
    return null
  }
  if (status === 'added' || status === 'deleted' || !original || !modified) {
    return {
      added: status === 'deleted' ? 0 : countLinesWithoutAllocation(modified),
      removed: status === 'added' ? 0 : countLinesWithoutAllocation(original)
    }
  }

  const origMap = new Map<string, number>()
  const originalLineCount = countDiffLinesIntoMultiset(original, origMap)
  let modifiedLineCount = 0
  let matched = 0

  forEachLine(modified, (lineStart, lineEnd) => {
    modifiedLineCount += 1
    const line = modified.slice(lineStart, lineEnd)
    const count = origMap.get(line) ?? 0
    if (count > 0) {
      origMap.set(line, count - 1)
      matched += 1
    }
  })

  return {
    added: modifiedLineCount - matched,
    removed: originalLineCount - matched
  }
}

function countDiffLinesIntoMultiset(content: string, lineCounts: Map<string, number>): number {
  let lineCount = 0
  forEachLine(content, (lineStart, lineEnd) => {
    lineCount += 1
    const line = content.slice(lineStart, lineEnd)
    lineCounts.set(line, (lineCounts.get(line) ?? 0) + 1)
  })
  return lineCount
}

export function countLinesWithoutAllocation(content: string): number {
  let lineCount = !content || content.endsWith('\n') ? 0 : 1
  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) === 10) {
      lineCount += 1
    }
  }
  return lineCount
}
