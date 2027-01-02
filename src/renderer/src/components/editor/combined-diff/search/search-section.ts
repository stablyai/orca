import type { IRange } from 'monaco-editor'
import { DefaultLinesDiffComputer } from 'monaco-editor/esm/vs/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js'
import { Searcher, SearchParams } from 'monaco-editor/esm/vs/editor/common/model/textModelSearch.js'
import { USUAL_WORD_SEPARATORS } from 'monaco-editor/esm/vs/editor/common/core/wordHelper.js'
import type {
  DiffLayout,
  Lines,
  Match,
  SectionRequest,
  SectionResult,
  Side
} from './diff-search-types'

function defaultLayout(
  original: string[],
  modified: string[],
  request: SectionRequest
): DiffLayout {
  const diff = new DefaultLinesDiffComputer().computeDiff(original, modified, {
    ignoreTrimWhitespace: request.ignoreTrimWhitespace,
    computeMoves: false,
    maxComputationTimeMs: 5000
  })
  if (diff.hitTimeout) {
    throw new Error('Diff computation timed out')
  }
  const lines = (range: { startLineNumber: number; endLineNumberExclusive: number }): Lines => ({
    start: range.startLineNumber,
    end: range.endLineNumberExclusive
  })
  const changes = diff.changes.map((c) => ({
    original: lines(c.original),
    modified: lines(c.modified)
  }))
  const hidden: DiffLayout['hidden'] = { original: [], modified: [] }
  // Mirror Monaco UnchangedRegion.fromDiffs, including the all-unchanged case.
  let left = 1,
    right = 1
  function gap(end: number, atEnd: boolean): void {
    const atStart = left === 1 && right === 1
    const length = end - left
    if (length < (atStart || atEnd ? 6 : 9)) {
      return
    }
    const startOffset = atStart ? 0 : 3
    const endOffset = length - (atEnd ? 0 : 3)
    hidden.original.push({ start: left + startOffset, end: left + endOffset })
    hidden.modified.push({ start: right + startOffset, end: right + endOffset })
  }
  for (const change of changes) {
    gap(change.original.start, false)
    left = change.original.end
    right = change.modified.end
  }
  gap(original.length + 1, true)
  return { changes, hidden, inline: request.inline }
}

function* visibleRanges(
  lines: string[],
  hidden: Lines[],
  multiline: boolean,
  searcher: Searcher
): Generator<IRange> {
  let start = 1
  for (const hole of [...hidden, { start: lines.length + 1, end: lines.length + 1 }]) {
    while (start < hole.start) {
      const end = multiline ? hole.start : start + 1
      const text = multiline ? lines.slice(start - 1, end - 1).join('\n') : lines[start - 1]
      let line = start,
        offset = 0
      const seek = (index: number): number => {
        while (line + 1 < end && index > offset + lines[line - 1].length) {
          offset += lines[line - 1].length + 1
          line++
        }
        return index - offset + 1
      }
      searcher.reset(0)
      for (let m = searcher.next(text); m; m = searcher.next(text)) {
        const startColumn = seek(m.index)
        const startLineNumber = line
        const endColumn = seek(m.index + m[0].length)
        yield { startLineNumber, startColumn, endLineNumber: line, endColumn }
      }
      start = end
    }
    start = hole.end
  }
}

function contains(outer: IRange, inner: IRange | undefined): boolean {
  return (
    !!inner &&
    (inner.startLineNumber > outer.startLineNumber ||
      (inner.startLineNumber === outer.startLineNumber &&
        inner.startColumn >= outer.startColumn)) &&
    (inner.endLineNumber < outer.endLineNumber ||
      (inner.endLineNumber === outer.endLineNumber && inner.endColumn <= outer.endColumn))
  )
}

export function searchSection(request: SectionRequest): SectionResult {
  const { query } = request
  const original = request.original.split(/\r\n|\r|\n/)
  const modified = request.modified.split(/\r\n|\r|\n/)
  const layout = request.layout ?? defaultLayout(original, modified, request)
  const params = new SearchParams(
    query.text,
    query.regex,
    query.matchCase,
    query.wholeWord ? USUAL_WORD_SEPARATORS : null
  ).parseSearchRequest()
  if (!params) {
    throw new Error('Invalid search')
  }
  const multiline = params.regex.multiline
  const searcher = new Searcher(params.wordSeparators, params.regex)
  const ordered: { group: number; line: number; column: number; match: Match }[] = []
  const context = new Map<string, Match>()
  function collect(side: Side, lines: string[]): void {
    let index = 0
    for (const range of visibleRanges(lines, layout.hidden[side], multiline, searcher)) {
      const { startLineNumber: line, startColumn: column, endLineNumber, endColumn } = range
      while (index < layout.changes.length && line >= layout.changes[index][side].end) {
        index++
      }
      const next = layout.changes[index]?.[side]
      const changed = next && line >= next.start
      const group = 3 * index + (changed ? (side === 'original' ? 1 : 2) : 0)
      const match: Match = { [side]: range }
      if (!next || endLineNumber < next.start) {
        // Align context by line and column, never by the matched string alone.
        const previous = layout.changes[index - 1]
        const delta =
          side === 'original' && previous ? previous.modified.end - previous.original.end : 0
        const align = (n: number, col: number): number => {
          if (side === 'modified' || !request.ignoreTrimWhitespace) {
            return col
          }
          const src = original[n - 1],
            dst = modified[n + delta - 1]
          return col + (dst.length - dst.trimStart().length) - (src.length - src.trimStart().length)
        }
        const key = [
          line + delta,
          align(line, column),
          endLineNumber + delta,
          align(endLineNumber, endColumn)
        ].join(':')
        if (side === 'original') {
          context.set(key, match)
          if (layout.inline) {
            continue
          }
        } else {
          const pair = context.get(key)
          if (pair) {
            pair.modified = range
            if (!layout.inline) {
              continue
            }
            match.original = pair.original
          }
        }
      }
      ordered.push({ group, line, column, match })
    }
  }
  collect('original', original)
  collect('modified', modified)
  ordered.sort((a, b) => a.group - b.group || a.line - b.line || a.column - b.column)
  const selection = query.selection
  const matches = ordered
    .filter(({ match }) => !selection || contains(selection.range, match[selection.side]))
    .map((row) => row.match)
  return { layout, matches }
}
