import { forEachLine } from '../../model-lifetime/buffer-text/text-line-offsets'
import type { DiffSection } from './diff-section-types'

// Past this many equal-line pairs, counts ignore line order so that typing in a diff cannot stall.
const MAX_ORDERED_LINE_PAIRS = 50_000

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

/** Counts added/removed lines like Git, except that CRLF and LF line endings are equal. */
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

  const originalLines = splitDiffLines(original)
  const modifiedLines = splitDiffLines(modified)
  const unchanged = countUnchangedLines(originalLines, modifiedLines)
  return {
    added: modifiedLines.length - unchanged,
    removed: originalLines.length - unchanged
  }
}

function splitDiffLines(content: string): string[] {
  const lines: string[] = []
  forEachLine(content, (lineStart, lineEnd) => {
    lines.push(content.slice(lineStart, lineEnd))
  })
  lines.pop()
  if (!content.endsWith('\n')) {
    // Git sees a last line without a newline as different; no other line can contain this mark.
    lines.push(`${content.slice(content.lastIndexOf('\n') + 1)}\n`)
  }
  return lines
}

/** Length of the longest common subsequence: the lines a minimal diff keeps. */
function countUnchangedLines(original: string[], modified: string[]): number {
  const shorter = Math.min(original.length, modified.length)
  let start = 0
  while (start < shorter && original[start] === modified[start]) {
    start += 1
  }
  let end = 0
  while (end < shorter - start && original.at(-1 - end) === modified.at(-1 - end)) {
    end += 1
  }

  // A single moved line shifts every line it crosses by one, even past the pair limit.
  const last = shorter - end - 1
  if (original.length === modified.length && start < last) {
    let movedDown = original[start] === modified[last]
    let movedUp = original[last] === modified[start]
    for (let i = start; i < last && (movedDown || movedUp); i += 1) {
      movedDown &&= original[i + 1] === modified[i]
      movedUp &&= original[i] === modified[i + 1]
    }
    if (movedDown || movedUp) {
      return shorter - 1
    }
  }

  const positions = new Map<string, number[]>()
  for (let index = original.length - end - 1; index >= start; index -= 1) {
    const found = positions.get(original[index])
    if (found) {
      found.push(index)
    } else {
      positions.set(original[index], [index])
    }
  }
  const middle = modified.slice(start, modified.length - end)
  const pairs = middle.reduce((sum, line) => sum + (positions.get(line)?.length ?? 0), 0)
  if (pairs > MAX_ORDERED_LINE_PAIRS) {
    return start + end + middle.filter((line) => positions.get(line)?.pop() !== undefined).length
  }

  // tails[n] is the earliest original line that can end a common run of n + 1 lines.
  const tails: number[] = []
  for (const line of middle) {
    for (const position of positions.get(line) ?? []) {
      let low = 0
      let high = tails.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (tails[mid] < position) {
          low = mid + 1
        } else {
          high = mid
        }
      }
      tails[low] = position
    }
  }
  return start + end + tails.length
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
