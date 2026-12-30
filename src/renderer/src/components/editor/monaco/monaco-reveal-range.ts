import type { DiskMatch } from '@/store/slices/editor/types/pending-editor-reveal'

export type MonacoRevealRange = {
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
}

export function computeMonacoRevealRange(params: {
  line: number
  column: number
  matchLength: number
  maxLine: number
  lineMaxColumn: number
}): MonacoRevealRange {
  const { line, column, matchLength, maxLine, lineMaxColumn } = params
  const safeLine = Math.min(Math.max(1, line), Math.max(1, maxLine))
  const safeStartColumn = Math.min(Math.max(1, column), Math.max(1, lineMaxColumn))

  // Stale or malformed lengths still need a valid one-column reveal range.
  const safeLength = Math.max(1, matchLength)
  const safeEndColumn = Math.min(safeStartColumn + safeLength, Math.max(2, lineMaxColumn))

  return {
    startLineNumber: safeLine,
    startColumn: safeStartColumn,
    endLineNumber: safeLine,
    endColumn: Math.max(safeStartColumn + 1, safeEndColumn)
  }
}

const LONE_CR_RE = /\r(?!\n)/
// Bounds click-time work on files made almost entirely of line breaks; past it the reveal keeps ripgrep's position.
const MAX_SCANNED_LINE_BREAKS = 500_000

/**
 * Ripgrep counts only LF as a line break, but a Monaco model also breaks at a lone CR.
 * Maps a position in ripgrep's lines to the model's line and column; text without a lone CR is unchanged.
 */
export function modelRevealPosition(
  content: string,
  position: { line: number; column: number; lfPosition?: boolean }
): { line: number; column: number } {
  const { line, column } = position
  // Why includes first: it skips LF-only files about 15x faster than the regex scan.
  if (
    !position.lfPosition ||
    line > MAX_SCANNED_LINE_BREAKS ||
    !content.includes('\r') ||
    !LONE_CR_RE.test(content)
  ) {
    return { line, column }
  }
  // Ripgrep and the Monaco model both drop a UTF-8 BOM that the content string keeps.
  let lineStart = content.charCodeAt(0) === 0xfeff ? 1 : 0
  for (let skipped = 1; skipped < line; skipped++) {
    const lf = content.indexOf('\n', lineStart)
    if (lf === -1) {
      return { line, column }
    }
    lineStart = lf + 1
  }
  const offset = lineStart + column - 1
  let loneCrs = 0
  let modelLineStart = lineStart
  let scanned = line
  for (
    let cr = content.indexOf('\r');
    cr !== -1 && cr < offset;
    cr = content.indexOf('\r', cr + 1)
  ) {
    if (++scanned > MAX_SCANNED_LINE_BREAKS) {
      return { line, column }
    }
    if (content.charCodeAt(cr + 1) !== 10) {
      loneCrs++
      modelLineStart = Math.max(modelLineStart, cr + 1)
    }
  }
  return { line: line + loneCrs, column: offset - modelLineStart + 1 }
}

type RevealPosition = { line: number; column: number; matchLength: number }

/** Where a match read from disk stands in the editor, whose text may have moved on since. */
export function locateDiskMatch(
  editorLines: readonly string[],
  position: RevealPosition,
  { match, fileMatches = [] }: DiskMatch
): RevealPosition {
  const isClipped = match.displayColumn !== undefined
  let diskLine = match.lineContent
  let start = (match.displayColumn ?? match.column) - 1
  if (isClipped && start > 0 && diskLine.startsWith('…')) {
    diskLine = diskLine.slice(1)
    start--
  }
  const end = start + (match.displayMatchLength ?? match.matchLength)
  if (isClipped && end < diskLine.length && diskLine.endsWith('…')) {
    diskLine = diskLine.slice(0, -1)
  }
  // Strip trailing CR after the truncation check so a literal '…\r' keeps its '…'.
  diskLine = diskLine.replace(/\r$/, '')
  const matchedText = diskLine.slice(start, end)
  if (!matchedText) {
    return position
  }

  const clipStart = position.column - 1 - start
  const copies: RevealPosition[] = []
  editorLines.forEach((text, index) => {
    let offset = text === diskLine ? 0 : -1
    if (isClipped) {
      offset = text.startsWith(diskLine, clipStart) ? clipStart : text.indexOf(diskLine)
    }
    if (offset >= 0) {
      copies.push({ ...position, line: index + 1, column: offset + start + 1 })
    }
  })
  const diskCopies = new Set(
    fileMatches.filter((m) => m.lineContent === match.lineContent).map((m) => m.line)
  )
  // Identical lines keep their order, so the third one on disk is the third one here.
  if (copies.length > 0 && copies.length === diskCopies.size) {
    return copies[[...diskCopies].filter((line) => line < match.line).length]
  }
  if (editorLines[position.line - 1]?.startsWith(matchedText, position.column - 1)) {
    return position
  }
  const [nearest] = copies.sort(
    (a, b) => Math.abs(a.line - position.line) - Math.abs(b.line - position.line)
  )
  // A bare caret: typing must not replace text that was never searched for.
  return nearest ?? { ...position, matchLength: 0 }
}
