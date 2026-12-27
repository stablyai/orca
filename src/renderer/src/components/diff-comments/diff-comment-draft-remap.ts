import type { DraftZoneEntry } from './diff-comment-view-zone-entry'

// A draft inside the edited lines keeps its carried position, clamped to the refreshed file.
export function remapDiffCommentDraft(
  draft: DraftZoneEntry['draft'],
  oldLines: readonly string[],
  newLines: readonly string[]
): DraftZoneEntry['draft'] {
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

// Treats the refresh as one edit between the common prefix and suffix, so duplicate lines never attract the draft.
function mapDiffCommentDraftThroughEdit(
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
  if (lineNumber === null) {
    return null
  }
  if (draft.startLine === undefined) {
    return { lineNumber }
  }
  const startLine = mapLine(draft.startLine)
  return startLine === null ? null : { startLine, lineNumber }
}
