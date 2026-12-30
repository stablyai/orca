import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { defaultRangeExtractor, type Range } from '@tanstack/react-virtual'
import { useSidebarRowsVirtualizer } from '@/components/sidebar/worktree-list/viewport/use-virtualizer'
import { useAppStore } from '@/store/index'
import type { NameMatchRowActions } from './use-name-match-row-actions'
import type { CombinedSearchRow } from './combined-search-rows'
import type { CombinedSearchResultsState } from './combined-search-types'
import type { CombinedSearchAnnouncement } from './combined-search-announcement'
import { CombinedSearchRowView, type ActivateRow, type ToNode } from './CombinedSearchRowView'

const OVERSCAN = 12
const ROW_HEIGHT = 24
const TEXT_SECTION_GAP = 6
const TEXT_FILE_ROW_HEIGHT = 28
const MATCH_ROW_HEIGHT = 20

function getRowHeight(row: CombinedSearchRow | undefined, index: number): number {
  if (!row) {
    return ROW_HEIGHT
  }
  if (row.type === 'section' && row.section === 'text' && index > 0) {
    return ROW_HEIGHT + TEXT_SECTION_GAP
  }
  if (row.type === 'file') {
    return TEXT_FILE_ROW_HEIGHT
  }
  return row.type === 'match' ? MATCH_ROW_HEIGHT : ROW_HEIGHT
}

/** One virtualized list for name and text results so ↑/↓ and scrolling cross both sections. */
export function CombinedSearchResults({
  model,
  activeIndex,
  listboxId,
  onActivateRow,
  announcement,
  announcementRevision,
  announcementWorktreeId,
  scopeLabel,
  query,
  nameQuery,
  rowActions,
  toNode,
  workspaceId,
  onFocusLost
}: CombinedSearchResultsState & {
  scopeLabel?: string
  query: string
  /** What the file names matched. */
  nameQuery: string
  rowActions: NameMatchRowActions
  toNode: ToNode
  workspaceId: string | null
  onFocusLost: () => void
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const { virtualizer, totalSize, virtualRows } = useSidebarRowsVirtualizer<HTMLDivElement>({
    count: model.count,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => getRowHeight(model.getRow(index), index),
    paddingStart: 4,
    paddingEnd: 8,
    overscan: OVERSCAN,
    getItemKey: model.getKey,
    // Keep the active option mounted so aria-activedescendant never points at a recycled row.
    rangeExtractor: useCallback(
      (range: Range) => {
        const indexes = defaultRangeExtractor(range)
        return activeIndex >= 0 && !indexes.includes(activeIndex)
          ? [...indexes, activeIndex].sort((a, b) => a - b)
          : indexes
      },
      [activeIndex]
    )
  })
  // Row views stay memoized across keystrokes; only the model lookup changes underneath them.
  const latestRef = useRef({ model, onActivateRow })
  useLayoutEffect(() => {
    latestRef.current = { model, onActivateRow }
  })
  const activate = useCallback<ActivateRow>((index, permanent) => {
    const { model: current, onActivateRow: activateRow } = latestRef.current
    const row = current.getRow(index)
    if (row) {
      activateRow(row, index, permanent)
    }
  }, [])

  useEffect(() => {
    if (activeIndex >= 0) {
      virtualizer.scrollToIndex(activeIndex, { align: 'auto' })
    }
  }, [activeIndex, virtualizer])

  return (
    <>
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto worktree-sidebar-scrollbar"
        data-combined-search-results=""
      >
        <div
          id={listboxId}
          role={listboxId ? 'listbox' : undefined}
          data-focus-behavior="page"
          className="relative w-full"
          style={{ height: totalSize }}
        >
          {virtualRows.map((item) => {
            const row = model.getRow(item.index)
            if (!row) {
              return null
            }
            return (
              <div
                key={item.key}
                // A wrapped error must push later rows down, so rows are measured, not only estimated.
                ref={virtualizer.measureElement}
                data-index={item.index}
                className="absolute left-2 right-0 top-0"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <CombinedSearchRowView
                  row={row}
                  index={item.index}
                  active={item.index === activeIndex}
                  onActivate={activate}
                  scopeLabel={scopeLabel}
                  // Only rows that read the query get it, so a keystroke leaves the others' memo intact.
                  query={row.type === 'search-text' ? query : row.type === 'name' ? nameQuery : ''}
                  rowActions={rowActions}
                  toNode={toNode}
                  workspaceId={workspaceId}
                  onFocusLost={onFocusLost}
                />
              </div>
            )
          })}
        </div>
      </div>
      <TextSearchAnnouncer
        announcement={announcement}
        revision={announcementRevision}
        worktreeId={announcementWorktreeId}
      />
    </>
  )
}

/**
 * The one polite live region for text outcomes. It clears, then sets the message a frame later, so
 * an equal message from a newer scan is announced again; an edit, option write, owner change or seed
 * in between cancels it.
 */
export function TextSearchAnnouncer({
  announcement,
  revision,
  worktreeId
}: {
  announcement: CombinedSearchAnnouncement | null
  /** The render's own search revision and workspace, rechecked against the store before speaking. */
  revision: number | undefined
  worktreeId: string | null
}): React.JSX.Element {
  const [text, setText] = useState('')
  const key = announcement?.key ?? null
  const message = announcement?.message ?? null
  useEffect(() => {
    if (key === null || message === null) {
      return
    }
    let second: number | null = null
    const first = requestAnimationFrame(() => {
      setText('')
      second = requestAnimationFrame(() => {
        second = null
        // A seed between the frames, or a purged workspace, makes this outcome stale.
        const live = worktreeId
          ? useAppStore.getState().fileSearchStateByWorktree[worktreeId]
          : undefined
        if (!live || live.searchRevision !== revision) {
          return
        }
        setText(message)
      })
    })
    return () => {
      cancelAnimationFrame(first)
      if (second !== null) {
        cancelAnimationFrame(second)
      }
    }
  }, [key, message, revision, worktreeId])
  return (
    <div
      className="sr-only"
      aria-live="polite"
      aria-atomic="true"
      data-combined-search-announcer=""
    >
      {text}
    </div>
  )
}
