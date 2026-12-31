import { diffArrays } from 'diff'
import type { editor, IPosition } from 'monaco-editor'

/** A run of old lines replaced by new ones; 0-based start, either side may be empty. */
export type LinesHunk = { oldStart: number; oldCount: number; newLines: string[] }

type TextRange = { start: number; end: number }
/** A word or symbol of the old line and what became of it; undefined when it was removed. */
type FollowedWord = TextRange & { moved: TextRange | undefined }
type RewrittenLine = { oldText: string; text: string; words: FollowedWord[] }
type SelectionEdge = 'start' | 'end' | 'caret'
type LineEdits = {
  oldLines: string[]
  hunks: LinesHunk[]
  /** Per old line number, so all carets and views of one update share one diff. */
  rewrittenLines: Map<number, RewrittenLine | undefined>
  charactersLeft: number
}

/** Moves view states for `oldLines` past `hunks`: carets and the first visible line stay on their text. */
export function viewStateFollower(
  oldLines: string[],
  hunks: LinesHunk[]
): (viewState: editor.ICodeEditorViewState) => editor.ICodeEditorViewState {
  const edits = {
    oldLines,
    hunks,
    rewrittenLines: new Map(),
    charactersLeft: MAX_REWRITTEN_CHARACTERS
  }
  return (viewState) => viewStateAfterLineEdits(viewState, edits)
}

function viewStateAfterLineEdits(
  viewState: editor.ICodeEditorViewState,
  edits: LineEdits
): editor.ICodeEditorViewState {
  const { oldLines, hunks } = edits
  const followsWords = viewState.cursorState.length <= MAX_CARETS_FOLLOWING_WORDS
  const afterEdits = (position: IPosition, edge: SelectionEdge): IPosition =>
    followsWords
      ? positionAfterEdits(position, edge, edits)
      : { lineNumber: lineAfterEdits(position.lineNumber, hunks), column: position.column }
  const followText = (position: IPosition, other: IPosition): IPosition => {
    const { lineNumber, column } = position
    const order = lineNumber - other.lineNumber || column - other.column
    // Selected whole lines stay whole, so only a selection ending within a line starts at its word.
    const startsSelection = order < 0 && other.column > 1
    const followed = afterEdits(position, startsSelection ? 'start' : order > 0 ? 'end' : 'caret')
    if (startsSelection) {
      // Once all its words are removed, a selection is empty and takes in no other text.
      const end = afterEdits(other, 'end')
      return end.lineNumber < followed.lineNumber ||
        (end.lineNumber === followed.lineNumber && end.column < followed.column)
        ? end
        : followed
    }
    if (column > 1 || lineNumber <= other.lineNumber) {
      return followed
    }
    // A selection ending at column 1 ends with the line above, so text added between stays outside.
    const endOfLineAbove = {
      lineNumber: lineNumber - 1,
      // A hidden tab's saved selection can lie past the end of the text.
      column: (oldLines.at(lineNumber - 2)?.length ?? 0) + 1
    }
    const above = afterEdits(endOfLineAbove, 'end')
    return { lineNumber: Math.min(followed.lineNumber, above.lineNumber + 1), column }
  }
  const { firstPosition, firstPositionDeltaTop } = viewState.viewState
  // As browsers do, a view scrolled to the very top stays there and shows lines added above.
  const atTop =
    firstPosition.lineNumber === 1 && firstPosition.column === 1 && firstPositionDeltaTop >= 0
  return {
    ...viewState,
    cursorState: viewState.cursorState.map((cursor) => ({
      ...cursor,
      selectionStart: followText(cursor.selectionStart, cursor.position),
      position: followText(cursor.position, cursor.selectionStart)
    })),
    viewState: {
      ...viewState.viewState,
      firstPosition: atTop
        ? firstPosition
        : { ...firstPosition, lineNumber: lineAfterEdits(firstPosition.lineNumber, hunks) }
    }
  }
}

/** The line's new number. A rewritten line keeps its place in the text that replaced it. */
function lineAfterEdits(line: number, hunks: LinesHunk[]): number {
  let shift = 0
  for (const { oldStart, oldCount, newLines } of hunks) {
    const offset = line - 1 - oldStart
    if (offset < 0) {
      break
    }
    if (offset < oldCount) {
      return oldStart + shift + Math.min(offset, Math.max(newLines.length - 1, 0)) + 1
    }
    shift += newLines.length - oldCount
  }
  return line + shift
}

/**
 * A caret in a rewritten line stays after the same word, so a formatted save does not move typing.
 * A selection keeps its first and last word and the spaces beside them, and takes in no text added there.
 */
function positionAfterEdits(
  { lineNumber, column }: IPosition,
  edge: SelectionEdge,
  edits: LineEdits
): IPosition {
  const kept = { lineNumber: lineAfterEdits(lineNumber, edits.hunks), column }
  if (column === 1 && edge !== 'start') {
    return kept
  }
  if (!edits.rewrittenLines.has(lineNumber)) {
    edits.rewrittenLines.set(lineNumber, rewrittenLine(lineNumber - 1, edits))
  }
  const rewritten = edits.rewrittenLines.get(lineNumber)
  if (!rewritten) {
    return kept
  }
  const offset = offsetAfterRewrite(rewritten, column - 1, edge)
  const before = rewritten.text.slice(0, offset).split('\n')
  return { lineNumber: kept.lineNumber + before.length - 1, column: before.at(-1)!.length + 1 }
}

/** What replaced this line; undefined when nothing did, or when it is unclear which part. */
function rewrittenLine(index: number, edits: LineEdits): RewrittenLine | undefined {
  const hunk = edits.hunks.find(
    ({ oldStart, oldCount }) => index >= oldStart && index < oldStart + oldCount
  )
  if (!hunk || (hunk.oldCount !== 1 && hunk.oldCount !== hunk.newLines.length)) {
    return undefined
  }
  const oldText = edits.oldLines[index]
  const lines = hunk.oldCount === 1 ? hunk.newLines : [hunk.newLines[index - hunk.oldStart]]
  const characters = lines.reduce(
    (sum, line) => sum + line.length + 1,
    Math.max(oldText.length, MIN_CHARACTERS_PER_LINE)
  )
  if (characters > edits.charactersLeft) {
    return undefined
  }
  edits.charactersLeft -= characters
  const text = lines.join('\n')
  // One line became several: split by a formatter if the words are the same, else lines were added.
  if (!text || (lines.length > 1 && wordsOf(oldText) !== wordsOf(text))) {
    return undefined
  }
  const words = followedWords(oldText, text)
  return words && { oldText, text, words }
}

/** Compares words without the spaces around them, since a formatter moves those freely. */
function followedWords(oldText: string, text: string): FollowedWord[] | undefined {
  const oldWords = wordRanges(oldText)
  const newWords = wordRanges(text)
  const changes = diffArrays(
    oldWords.map(({ start, end }) => oldText.slice(start, end)),
    newWords.map(({ start, end }) => text.slice(start, end)),
    { maxEditLength: MAX_CHANGED_WORDS }
  )
  if (!changes) {
    return undefined
  }
  const moved: (TextRange | undefined)[] = []
  let newAt = 0
  for (const [i, { added, removed, value }] of changes.entries()) {
    if (added && changes[i - 1]?.removed) {
      continue
    }
    const next = changes[i + 1]
    const newCount = removed ? (next?.added ? next.value.length : 0) : value.length
    if (!added) {
      const replacements = newWords.slice(newAt, newAt + newCount)
      moved.push(...value.map((_, word) => replacements.at(word)))
    }
    newAt += newCount
  }
  return oldWords.map((word, i) => ({ ...word, moved: moved[i] }))
}

function wordRanges(text: string): TextRange[] {
  return Array.from(text.matchAll(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu), ({ 0: word, index }) => ({
    start: index,
    end: index + word.length
  }))
}

function wordsOf(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, '')
}

// Each caret may need its own diff; minified or fully rewritten lines must not stall the update.
const MAX_CARETS_FOLLOWING_WORDS = 15
const MAX_REWRITTEN_CHARACTERS = 10_000
const MIN_CHARACTERS_PER_LINE = 300
const MAX_CHANGED_WORDS = 100

/** The place behind the same word in the new text, or before it for the start of a selection. */
function offsetAfterRewrite(
  { oldText, text, words }: RewrittenLine,
  offset: number,
  edge: SelectionEdge
): number {
  if (edge === 'start') {
    const first = words.find(({ end, moved }) => moved && end > offset)
    if (first?.moved) {
      if (offset >= first.start) {
        return Math.min(first.moved.start + offset - first.start, first.moved.end)
      }
      const before = text.slice(0, first.moved.start)
      if (offset === 0 && !before.trim()) {
        return 0
      }
      const selectedSpaces = spacesAtEnd(oldText.slice(offset, first.start))
      return first.moved.start - Math.min(selectedSpaces, spacesAtEnd(before))
    }
  }
  const next = words.find(({ end }) => end >= offset)
  // A word right behind the end of a selection is not part of it.
  if (next?.moved && (edge === 'end' ? next.start < offset : next.start <= offset)) {
    return Math.min(next.moved.start + offset - next.start, next.moved.end)
  }
  const previous = words.findLast(({ end, moved }) => moved && end <= offset)
  const behind = previous?.moved?.end ?? 0
  // Added text such as `;` stays behind the caret, and so does a line break.
  const spaces = text.slice(behind).search(/[^ \t]|$/)
  return behind + Math.min(offset - (previous?.end ?? 0), spaces)
}

function spacesAtEnd(text: string): number {
  const line = text.slice(text.lastIndexOf('\n') + 1)
  return line.length - line.trimEnd().length
}
