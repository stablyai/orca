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
  /** Selects through the end of this line instead of matchLength columns. */
  endLine?: number
  maxLine: number
  getLineMaxColumn: (line: number) => number
}): MonacoRevealRange {
  const { line, column, matchLength, endLine, maxLine, getLineMaxColumn } = params
  const safeLine = Math.min(Math.max(1, line), Math.max(1, maxLine))
  const lineMaxColumn = getLineMaxColumn(safeLine)
  const safeStartColumn = Math.min(Math.max(1, column), Math.max(1, lineMaxColumn))
  if (endLine !== undefined) {
    const safeEndLine = Math.min(Math.max(safeLine, endLine), Math.max(1, maxLine))
    return {
      startLineNumber: safeLine,
      startColumn: safeStartColumn,
      endLineNumber: safeEndLine,
      endColumn: getLineMaxColumn(safeEndLine)
    }
  }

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
