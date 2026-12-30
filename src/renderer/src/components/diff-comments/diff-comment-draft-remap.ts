import type { DraftZoneEntry } from './diff-comment-view-zone-entry'

// A draft whose text is gone from the edited lines keeps its carried position, clamped to the refreshed file.
export function remapDiffCommentDraft(
  draft: DraftZoneEntry['draft'],
  oldLines: readonly string[],
  newLines: readonly string[]
): DraftZoneEntry['draft'] {
  const firstLine = draft.startLine ?? draft.lineNumber
  const delta = newLines.length - oldLines.length
  const isUnmoved = oldLines.slice(0, draft.lineNumber).every((line, i) => line === newLines[i])
  // A new neighbor can share the opening line, so an intact selection moves as one with the lines below it.
  if (
    !isUnmoved &&
    oldLines.slice(firstLine - 1).every((line, i) => line === newLines[firstLine - 1 + delta + i])
  ) {
    const lineNumber = draft.lineNumber + delta
    return draft.startLine === undefined
      ? { lineNumber }
      : { startLine: draft.startLine + delta, lineNumber }
  }
  if (!isUnmoved && firstLine < draft.lineNumber) {
    const text = oldLines.slice(firstLine - 1, draft.lineNumber)
    const found = findOnlyOccurrence(newLines, text, 0, newLines.length)
    if (
      found !== null &&
      findOnlyOccurrence(oldLines, text, 0, oldLines.length) === firstLine - 1
    ) {
      return { startLine: found + 1, lineNumber: found + text.length }
    }
  }
  return (
    mapDiffCommentDraftThroughEdit(draft, oldLines, newLines) ??
    clampDiffCommentDraft(draft, newLines.length)
  )
}

function clampDiffCommentDraft(
  draft: DraftZoneEntry['draft'],
  lineCount: number
): DraftZoneEntry['draft'] {
  const lineNumber = Math.min(draft.lineNumber, lineCount)
  return draft.startLine === undefined
    ? { lineNumber }
    : { startLine: Math.min(draft.startLine, lineNumber), lineNumber }
}

// Treats the refresh as one edit between the common prefix and suffix; inside it only unique text carries the draft.
export function mapDiffCommentDraftThroughEdit(
  draft: DraftZoneEntry['draft'],
  oldLines: readonly string[],
  newLines: readonly string[]
): DraftZoneEntry['draft'] | null {
  const shared = Math.min(oldLines.length, newLines.length)
  let prefix = 0
  while (prefix < shared && oldLines[prefix] === newLines[prefix]) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < shared - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }
  const suffixStart = oldLines.length - suffix
  const delta = newLines.length - oldLines.length
  const mapLine = (line: number): number | null =>
    line <= prefix ? line : line > suffixStart ? line + delta : null

  const lineNumber = mapLine(draft.lineNumber)
  const startLine = draft.startLine === undefined ? undefined : mapLine(draft.startLine)
  if (lineNumber !== null && startLine !== null) {
    return startLine === undefined ? { lineNumber } : { startLine, lineNumber }
  }

  const firstLine = draft.startLine ?? draft.lineNumber
  const text = oldLines.slice(firstLine - 1, draft.lineNumber)
  if (findOnlyOccurrence(oldLines, text, prefix, suffixStart) === null) {
    return null
  }
  const found = findOnlyOccurrence(newLines, text, prefix, newLines.length - suffix)
  if (found === null) {
    return null
  }
  return draft.startLine === undefined
    ? { lineNumber: found + 1 }
    : { startLine: found + 1, lineNumber: found + text.length }
}

// Knuth-Morris-Pratt, so a long run of identical lines stays linear.
function findOnlyOccurrence(
  lines: readonly string[],
  text: readonly string[],
  start: number,
  end: number
): number | null {
  const fallback = [0]
  const extendMatch = (length: number, line: string): number => {
    let matched = length
    while (matched > 0 && text[matched] !== line) {
      matched = fallback[matched - 1]
    }
    return text[matched] === line ? matched + 1 : 0
  }
  for (let index = 1; index < text.length; index++) {
    fallback.push(extendMatch(fallback[index - 1], text[index]))
  }
  let found: number | null = null
  let matched = 0
  for (let index = start; index < end; index++) {
    matched = extendMatch(matched, lines[index])
    if (matched === text.length) {
      if (found !== null) {
        return null
      }
      found = index + 1 - matched
    }
  }
  return found
}
