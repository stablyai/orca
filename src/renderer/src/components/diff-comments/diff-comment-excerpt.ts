import type { editor } from 'monaco-editor'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import {
  getReviewExcerptLines,
  MAX_EXCERPT_LINES
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'

// Notes are stored and synced whole, so a line of a minified file must not travel with one.
const MAX_EXCERPT_LINE_LENGTH = 500

/** The noted code to keep with a diff note, or undefined when those lines are blank. */
export function getDiffCommentExcerpt(
  modelLines: readonly string[],
  note: Pick<DiffComment, 'lineNumber' | 'startLine'>
): string | undefined {
  const firstLine = note.startLine ?? note.lineNumber
  const noted = modelLines.slice(firstLine - 1, note.lineNumber)
  const excerpt = getReviewExcerptLines(noted.join('\n'), {
    startLine: 1,
    lineNumber: noted.length
  })
    .map((line) => ellipsizeCodeUnits(line, MAX_EXCERPT_LINE_LENGTH))
    .join('\n')
  return noted.some((line) => line.trim()) ? excerpt : undefined
}

type NotedModel = Pick<
  editor.ITextModel,
  'getLineContent' | 'getLineCount' | 'getLinesContent' | 'getVersionId'
>
type LineIndex = {
  versionId: number
  lines: readonly string[]
  firstLineWithText: ReadonlyMap<string, number>
  /** For each line number, the next line with the same text, or 0. */
  nextLineWithSameText: Int32Array
  /** Monaco asks for a note's line several times per layout. */
  noteLines: WeakMap<DiffComment, number>
}

// Many notes and their resizes look in the same text, so it is read once per version.
const lineIndexes = new WeakMap<NotedModel, LineIndex>()

function getLineIndex(model: NotedModel): LineIndex {
  const versionId = model.getVersionId()
  const cached = lineIndexes.get(model)
  if (cached?.versionId === versionId) {
    return cached
  }
  const lines = model.getLinesContent()
  const firstLineWithText = new Map<string, number>()
  const nextLineWithSameText = new Int32Array(lines.length + 1)
  for (let line = lines.length; line > 0; line--) {
    const text = lines[line - 1].trimEnd()
    nextLineWithSameText[line] = firstLineWithText.get(text) ?? 0
    firstLineWithText.set(text, line)
  }
  const lineIndex: LineIndex = {
    versionId,
    lines,
    firstLineWithText,
    nextLineWithSameText,
    noteLines: new WeakMap()
  }
  lineIndexes.set(model, lineIndex)
  return lineIndex
}

/** The line to show a saved note under: its own, unless its code is now in exactly one other place. */
export function findDiffCommentLine(model: NotedModel, note: DiffComment): number {
  const { source, selectedText, startLine, lineNumber } = note
  if (source !== 'diff' || !selectedText) {
    return lineNumber
  }
  const savedStart = startLine ?? lineNumber
  const height = lineNumber - savedStart + 1
  const savedLines = selectedText.split('\n')
  // An excerpt saved without its middle or the end of a line can't be found again.
  if (
    height > MAX_EXCERPT_LINES ||
    savedLines.some((line) => line.length >= MAX_EXCERPT_LINE_LENGTH && line.endsWith('\u2026'))
  ) {
    return lineNumber
  }
  // Blank lines at the end of a range are not saved.
  while (savedLines.length < height) {
    savedLines.push('')
  }
  const isAt = (start: number, getLine: (line: number) => string | undefined): boolean =>
    savedLines.every((text, index) => (getLine(start + index) ?? '').trimEnd() === text.trimEnd())
  const lineCount = model.getLineCount()
  if (
    isAt(savedStart, (line) =>
      line >= 1 && line <= lineCount ? model.getLineContent(line) : undefined
    )
  ) {
    return lineNumber
  }
  const { lines, firstLineWithText, nextLineWithSameText, noteLines } = getLineIndex(model)
  const known = noteLines.get(note)
  if (known !== undefined) {
    return known
  }
  let found: number | undefined
  let start = firstLineWithText.get(savedLines[0].trimEnd()) ?? 0
  for (; start > 0; start = nextLineWithSameText[start]) {
    const end = start + height - 1
    if (end <= lineCount && isAt(start, (line) => lines[line - 1])) {
      if (found !== undefined) {
        found = lineNumber
        break
      }
      found = end
    }
  }
  const noteLine = found ?? lineNumber
  noteLines.set(note, noteLine)
  return noteLine
}
