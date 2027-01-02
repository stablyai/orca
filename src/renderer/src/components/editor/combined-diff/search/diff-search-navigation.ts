import { useCallback, useLayoutEffect, useRef } from 'react'
import type { editor, IRange } from 'monaco-editor'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  COMBINED_DIFF_HEADER_SELECTOR,
  COMBINED_DIFF_ROW_SELECTOR
} from '../scroll-viewport/combined-diff-viewport'
import { isInline, type DiffSearchEditors } from './diff-search-editors'
import type { DiffLayout, Match, SearchPosition, SectionResult } from './diff-search-types'
import { highlightDeletions } from './inline-deletions'
import type { SearchResults } from './use-diff-search'

export type Target = { key: string; match: Match; localIndex: number; sectionCount: number }

// Only follow a path when the original area disappeared. A branch row can share that path.
export function resolvePosition(
  position: SearchPosition | undefined,
  indices: ReadonlyMap<string, number>,
  sections: readonly DiffSection[]
): SearchPosition | undefined {
  const path = position?.hit?.uncommittedPath
  if (!position || !path || indices.has(position.key)) {
    return position
  }
  const moved = sections.find((section) => section.area !== undefined && section.path === path)
  return moved ? { ...position, key: moved.key } : position
}

export function isRevealed(position: SearchPosition | undefined, target: Target): boolean {
  if (!position?.hit || position.key !== target.key) {
    return false
  }
  const range = target.match[position.side]
  return range?.startLineNumber === position.lineNumber && range.startColumn === position.column
}

export function matchPosition(
  { key, match, localIndex, sectionCount }: Target,
  section: DiffSection
): SearchPosition | undefined {
  const range = match.modified ?? match.original
  if (!range) {
    return
  }
  return {
    key,
    side: match.modified ? 'modified' : 'original',
    lineNumber: range.startLineNumber,
    column: range.startColumn,
    hit: { localIndex, sectionCount, uncommittedPath: section.area ? section.path : undefined }
  }
}

// In a replacement the removed lines precede the added lines, even in two panes.
function atOrAfter(match: Match, position: SearchPosition, layout: DiffLayout): boolean {
  const { side, lineNumber, column } = position
  const range = match[side]
  if (range) {
    return (
      range.startLineNumber > lineNumber ||
      (range.startLineNumber === lineNumber && range.startColumn >= column)
    )
  }
  const other = side === 'original' ? 'modified' : 'original'
  const otherLine = match[other]?.startLineNumber
  if (!otherLine) {
    return false
  }
  let delta = 0
  for (const change of layout.changes) {
    if (otherLine < change[other].start) {
      break
    }
    if (otherLine < change[other].end) {
      return lineNumber < (side === 'original' ? change.original.end : change.modified.start)
    }
    delta = change[side].end - change[other].end
  }
  return otherLine + delta >= lineNumber
}

function startIndex(
  results: SearchResults,
  position: SearchPosition,
  indices: ReadonlyMap<string, number>
): number {
  const at = indices.get(position.key) ?? 0
  let before = 0
  for (const [key, section] of results.sections) {
    if (key === position.key) {
      // An edit above a hit can move it in either direction without changing its ordinal.
      if (position.hit?.sectionCount === section.matches.length) {
        return before + position.hit.localIndex
      }
      let low = 0
      let high = section.matches.length
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        if (atOrAfter(section.matches[mid], position, section.layout)) {
          high = mid
        } else {
          low = mid + 1
        }
      }
      return before + low
    }
    if ((indices.get(key) ?? 0) > at) {
      break
    }
    before += section.matches.length
  }
  return before
}

function sameRange(a?: IRange, b?: IRange): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.startLineNumber === b.startLineNumber &&
      a.startColumn === b.startColumn &&
      a.endLineNumber === b.endLineNumber &&
      a.endColumn === b.endColumn)
  )
}

export function findTarget(
  results: SearchResults | undefined,
  position: SearchPosition | undefined,
  indices: ReadonlyMap<string, number>,
  offset = 0
) {
  if (!results?.count) {
    return
  }
  if (results.pending && position?.hit && !results.sections.has(position.key)) {
    return
  }
  const start = position ? startIndex(results, position, indices) : 0
  const index = (start + offset + results.count) % results.count
  let local = index
  for (const [key, { matches }] of results.sections) {
    if (local < matches.length) {
      return { key, match: matches[local], index, localIndex: local, sectionCount: matches.length }
    }
    local -= matches.length
  }
  return undefined
}

function decorate(diff: editor.IStandaloneDiffEditor, result: SectionResult) {
  const original = diff.getOriginalEditor()
  const modified = diff.getModifiedEditor()
  const sides = (['original', 'modified'] as const).map((side) => {
    const pane = side === 'original' ? original : modified
    const normal = pane.createDecorationsCollection(
      result.matches.flatMap((match) => {
        const range = match[side]
        return range ? [{ range, options: { inlineClassName: 'combined-diff-search-match' } }] : []
      })
    )
    const current = pane.createDecorationsCollection()
    return { side, normal, current }
  })
  const deletions =
    isInline(diff) && result.matches.some((m) => m.original && !m.modified)
      ? highlightDeletions(diff, result)
      : undefined
  let active: Match | undefined
  return {
    diff,
    matches: result.matches,
    select(match: Match | undefined) {
      if (match === active) {
        return
      }
      active = match
      for (const { side, current } of sides) {
        const range = match?.[side]
        current.set(
          range ? [{ range, options: { inlineClassName: 'combined-diff-search-current' } }] : []
        )
      }
      deletions?.select(match)
    },
    reveal(match: Match): { top: number; height: number } | undefined {
      if (deletions && !match.modified) {
        const rect = deletions.rect(match)
        if (!rect?.height) {
          return
        }
        const bounds = modified.getContainerDomNode().getBoundingClientRect()
        const left = bounds.left + modified.getLayoutInfo().contentLeft
        if (rect.left < left || rect.right > bounds.right) {
          modified.setScrollLeft(modified.getScrollLeft() + rect.left - left - 12)
        }
        return rect
      }
      const pane = match.modified ? modified : original
      const range = match.modified ?? match.original
      if (!range) {
        return
      }
      const position = { lineNumber: range.startLineNumber, column: range.startColumn }
      const cursor = pane.getScrolledVisiblePosition(position)
      if (!cursor) {
        return
      }
      const layout = pane.getLayoutInfo()
      if (cursor.left < layout.contentLeft || cursor.left > layout.width - 48) {
        pane.setScrollLeft(pane.getScrollLeft() + cursor.left - layout.contentLeft - 12)
      }
      return {
        top: pane.getContainerDomNode().getBoundingClientRect().top + cursor.top,
        height: cursor.height
      }
    },
    dispose() {
      for (const { normal, current } of sides) {
        normal.clear()
        current.clear()
      }
      deletions?.dispose()
    }
  }
}

export function useDiffHighlights(
  editors: DiffSearchEditors,
  results: SearchResults | undefined,
  current: Target | undefined,
  viewport: React.RefObject<HTMLDivElement | null>
) {
  const marks = useRef(new Map<string, ReturnType<typeof decorate>>())
  const frame = useRef(0)
  const cancel = useCallback((): void => {
    cancelAnimationFrame(frame.current)
    frame.current = 0
  }, [])

  useLayoutEffect(() => {
    const painted = marks.current
    return () => {
      cancel()
      for (const mark of painted.values()) {
        mark.dispose()
      }
      painted.clear()
    }
  }, [cancel])

  useLayoutEffect(() => {
    for (const [key, mark] of marks.current) {
      if (
        editors.mounted.get(key) !== mark.diff ||
        results?.sections.get(key)?.matches !== mark.matches
      ) {
        mark.dispose()
        marks.current.delete(key)
      }
    }
    for (const [key, diff] of editors.mounted) {
      const result = results?.sections.get(key)
      if (!result?.matches.length) {
        continue
      }
      let mark = marks.current.get(key)
      if (!mark) {
        mark = decorate(diff, result)
        marks.current.set(key, mark)
      }
      mark.select(current?.key === key ? current.match : undefined)
    }
  }, [editors, results, current?.key, current?.match])

  function reveal(target: Target): void {
    cancel()
    const attempts = { remaining: 90, stable: 0 }
    const adjust = (): void => {
      const container = viewport.current
      if (!container || attempts.remaining === 0) {
        return
      }
      attempts.remaining -= 1
      const mark = marks.current.get(target.key)
      const diff = mark?.diff
      if (mark && diff && diff === editors.mounted.get(target.key) && diff.getLineChanges()) {
        const match = mark.matches.includes(target.match)
          ? target.match
          : mark.matches.find(
              (m) =>
                sameRange(m.original, target.match.original) &&
                sameRange(m.modified, target.match.modified)
            )
        if (!match) {
          return
        }
        const position = mark.reveal(match)
        if (position) {
          const header = diff
            .getContainerDomNode()
            .closest(COMBINED_DIFF_ROW_SELECTOR)
            ?.querySelector(COMBINED_DIFF_HEADER_SELECTOR)
          const bounds = container.getBoundingClientRect()
          const top = bounds.top + (header?.getBoundingClientRect().height ?? 0)
          if (position.top < top || position.top + position.height > bounds.bottom) {
            container.scrollTop += position.top - (top + bounds.bottom - position.height) / 2
            attempts.stable = 0
          } else {
            attempts.stable += 1
            if (attempts.stable >= 4) {
              return
            }
          }
        }
      }
      frame.current = requestAnimationFrame(adjust)
    }
    frame.current = requestAnimationFrame(adjust)
  }
  return { cancel, reveal }
}
