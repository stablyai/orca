import type { editor } from 'monaco-editor'
import { isFullWidthCharacter } from 'monaco-editor/esm/vs/base/common/strings.js'
import { createDomTextSearchHighlights } from '@/lib/text-search/dom-text-search-highlights'
import type { Lines, Match, SectionResult } from './diff-search-types'

const highlights = createDomTextSearchHighlights({
  match: 'combined-diff-match',
  active: 'combined-diff-active'
})

type Endpoints = Map<number, Map<number, { node: Text; offset: number } | undefined>>

// Monaco renders deleted lines outside the inline editor's text model, in one view zone per hunk.
function indexZone(
  zone: Element,
  lines: Lines,
  model: editor.ITextModel,
  tabSize: number,
  points: Endpoints
): void {
  const rows = zone.querySelectorAll('.view-line')
  let row = 0
  for (let n = lines.start; n < lines.end; n++) {
    if (n > model.getLineCount()) {
      break
    }
    const source = model.getLineContent(n)
    const positions = points.get(n)
    let column = 0
    do {
      const element = rows[row++]
      if (!element) {
        return
      }
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let visible = 0
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!(node instanceof Text)) {
          continue
        }
        for (let i = 0; i < node.length && column < source.length;) {
          const char = source[column]
          const width = char === '\t' ? tabSize - (visible % tabSize) : 1
          const rendered = node.data.slice(i, i + width).replaceAll('\u00a0', ' ')
          if (char === '\t' ? !/^ +$/.test(rendered) : rendered !== char.replace('\u00a0', ' ')) {
            return
          }
          if (positions?.has(column)) {
            positions.set(column, { node, offset: i })
          }
          column++
          i += width
          visible += isFullWidthCharacter(char.charCodeAt(0)) ? 2 : width
          if (positions?.has(column)) {
            positions.set(column, { node, offset: i })
          }
        }
      }
    } while (column < source.length)
  }
}

function deletionRanges(
  diff: editor.IStandaloneDiffEditor,
  result: SectionResult
): Map<Match, Range> {
  const ranges = new Map<Match, Range>()
  const models = diff.getModel()
  if (!models) {
    return ranges
  }
  const zones = diff.getContainerDomNode().querySelectorAll('.line-delete-selectable')
  const deletions = result.layout.changes.map((c) => c.original).filter((r) => r.start < r.end)
  if (deletions.length !== zones.length) {
    return ranges
  }
  const tabSize = models.modified.getOptions().tabSize
  // Keep only the boundaries we will paint, even for a multi-megabyte deletion.
  const points: Endpoints = new Map()
  function request(line: number, column: number): void {
    const positions =
      points.get(line) ?? new Map<number, { node: Text; offset: number } | undefined>()
    positions.set(column - 1, undefined)
    points.set(line, positions)
  }
  for (const { original, modified } of result.matches) {
    if (original && !modified) {
      request(original.startLineNumber, original.startColumn)
      request(original.endLineNumber, original.endColumn)
    }
  }
  let index = 0
  let indexed = -1
  for (const match of result.matches) {
    if (!match.original || match.modified) {
      continue
    }
    const r = match.original
    while (index < deletions.length && deletions[index].end <= r.startLineNumber) {
      index++
    }
    const lines = deletions[index]
    if (!lines || r.startLineNumber < lines.start) {
      continue
    }
    if (index !== indexed) {
      indexZone(zones[index], lines, models.original, tabSize, points)
      indexed = index
    }
    const start = points.get(r.startLineNumber)?.get(r.startColumn - 1)
    const end = points.get(r.endLineNumber)?.get(r.endColumn - 1)
    if (!start || !end) {
      continue
    }
    const range = new Range()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    ranges.set(match, range)
  }
  return ranges
}

export function highlightDeletions(diff: editor.IStandaloneDiffEditor, result: SectionResult) {
  const instance = {}
  let active: Match | undefined
  let ranges = new Map<Match, Range>()
  function paint(): void {
    highlights.clear(instance)
    ranges = deletionRanges(diff, result)
    highlights.setMatches(instance, [...ranges.values()])
    if (active) {
      highlights.setActive(instance, ranges.get(active))
    }
  }
  paint()
  const observer = new MutationObserver(paint)
  const zones = diff.getModifiedEditor().getContainerDomNode().querySelector('.view-zones')
  if (zones) {
    observer.observe(zones, { childList: true, subtree: true, characterData: true })
  }
  return {
    select(match: Match | undefined) {
      active = match
      highlights.setActive(instance, match && ranges.get(match))
    },
    rect(match: Match) {
      return ranges.get(match)?.getBoundingClientRect()
    },
    dispose() {
      observer.disconnect()
      highlights.clear(instance)
    }
  }
}
