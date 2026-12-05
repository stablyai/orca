import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import type { GitHistoryItemViewModel } from '../../../../../shared/git/history/git-history-graph'
import {
  getGitGraphLayout,
  getGitGraphLayoutStore,
  setGitGraphLayout
} from './git-graph-tab-controllers'
import {
  applyGitGraphAutoFitColumn,
  buildGitGraphGridTemplate,
  clampGitGraphDetailsWidth,
  computeGitGraphDetailsMaxWidth,
  computeGitGraphDividerGuideX,
  computeGitGraphMinWidth,
  GIT_GRAPH_DEFAULT_LAYOUT,
  resetGitGraphColumn,
  resizeGitGraphColumn,
  resolveGitGraphColumnWidths,
  type GitGraphColumnKey,
  type GitGraphLayout,
  type ResolvedGitGraphColumnWidths
} from './git-graph-columns'
import { measureGitGraphColumnAutoFitWidth } from './git-graph-auto-fit'

type ColumnDragSnapshot = { layout: GitGraphLayout; resolved: ResolvedGitGraphColumnWidths }
type DetailsDragSnapshot = { layout: GitGraphLayout; startWidth: number; maxWidth: number }

export function useGitGraphColumns({
  bodyRef,
  scrollRef,
  rows,
  virtualRows,
  maxGraphWidth
}: {
  bodyRef: React.RefObject<HTMLDivElement | null>
  scrollRef: React.RefObject<HTMLDivElement | null>
  rows: readonly GitHistoryItemViewModel[]
  virtualRows: readonly { index: number }[]
  maxGraphWidth: number
}) {
  const committedLayout = useStore(getGitGraphLayoutStore())
  const [draftLayout, setDraftLayout] = useState<GitGraphLayout | null>(null)
  const [resizingColumn, setResizingColumn] = useState<GitGraphColumnKey | null>(null)
  const [tableContainerWidth, setTableContainerWidth] = useState(0)
  const [bodyWidth, setBodyWidth] = useState(0)

  const layout = draftLayout ?? committedLayout
  const resolvedWidths = resolveGitGraphColumnWidths(layout, tableContainerWidth)
  const columns = buildGitGraphGridTemplate(layout)
  const tableMinWidth = computeGitGraphMinWidth(layout)
  const dividerGuideX = resizingColumn
    ? computeGitGraphDividerGuideX(resolvedWidths, resizingColumn)
    : null

  const columnDragRef = useRef<ColumnDragSnapshot | null>(null)
  const detailsDragRef = useRef<DetailsDragSnapshot | null>(null)
  const rowsRef = useRef(rows)
  const virtualRowsRef = useRef(virtualRows)
  const resolvedWidthsRef = useRef(resolvedWidths)
  useLayoutEffect(() => {
    rowsRef.current = rows
    virtualRowsRef.current = virtualRows
    resolvedWidthsRef.current = resolvedWidths
  }, [rows, virtualRows, resolvedWidths])

  useLayoutEffect(() => {
    const scrollEl = scrollRef.current
    const bodyEl = bodyRef.current
    if (!scrollEl && !bodyEl) {
      return
    }
    const syncWidths = (): void => {
      if (scrollEl) {
        setTableContainerWidth((prev) =>
          prev === scrollEl.clientWidth ? prev : scrollEl.clientWidth
        )
      }
      if (bodyEl) {
        setBodyWidth((prev) => (prev === bodyEl.clientWidth ? prev : bodyEl.clientWidth))
      }
    }
    syncWidths()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(syncWidths)
    if (scrollEl) {
      observer.observe(scrollEl)
    }
    if (bodyEl) {
      observer.observe(bodyEl)
    }
    return () => observer.disconnect()
  }, [bodyRef, scrollRef])

  const commitColumnWidth = useCallback(
    (
      base: GitGraphLayout,
      resolved: ResolvedGitGraphColumnWidths,
      column: GitGraphColumnKey,
      delta: number
    ) => {
      const next = resizeGitGraphColumn(
        base,
        resolved,
        column,
        resolved[column] + delta,
        maxGraphWidth
      )
      setGitGraphLayout(next)
      if (delta <= 0) {
        return
      }
      requestAnimationFrame(() => {
        const scrollEl = scrollRef.current
        if (!scrollEl) {
          return
        }
        const edgeX = computeGitGraphDividerGuideX(
          resolveGitGraphColumnWidths(next, scrollEl.clientWidth),
          column
        )
        if (edgeX > scrollEl.scrollLeft + scrollEl.clientWidth - 12) {
          scrollEl.scrollLeft = edgeX - scrollEl.clientWidth + 12
        }
      })
    },
    [maxGraphWidth, scrollRef]
  )

  const beginColumnDrag = useCallback(
    (column: GitGraphColumnKey) => {
      const current = getGitGraphLayout()
      columnDragRef.current = {
        layout: current,
        resolved: resolveGitGraphColumnWidths(current, scrollRef.current?.clientWidth ?? 0)
      }
      setResizingColumn(column)
    },
    [scrollRef]
  )

  const draftColumnDelta = useCallback(
    (column: GitGraphColumnKey, delta: number) => {
      const snapshot = columnDragRef.current
      if (!snapshot) {
        return
      }
      setDraftLayout(
        resizeGitGraphColumn(
          snapshot.layout,
          snapshot.resolved,
          column,
          snapshot.resolved[column] + delta,
          maxGraphWidth
        )
      )
    },
    [maxGraphWidth]
  )

  const commitColumnDelta = useCallback(
    (column: GitGraphColumnKey, delta: number) => {
      const snapshot = columnDragRef.current
      columnDragRef.current = null
      setResizingColumn(null)
      setDraftLayout(null)
      if (snapshot) {
        commitColumnWidth(getGitGraphLayout(), snapshot.resolved, column, delta)
      }
    },
    [commitColumnWidth]
  )

  const cancelColumnDrag = useCallback(() => {
    columnDragRef.current = null
    setResizingColumn(null)
    setDraftLayout(null)
  }, [])

  const stepColumn = useCallback(
    (column: GitGraphColumnKey, delta: number) => {
      const current = getGitGraphLayout()
      const resolved = resolveGitGraphColumnWidths(current, scrollRef.current?.clientWidth ?? 0)
      commitColumnWidth(current, resolved, column, delta)
    },
    [commitColumnWidth, scrollRef]
  )

  const resetColumn = useCallback((column: GitGraphColumnKey) => {
    setGitGraphLayout(resetGitGraphColumn(getGitGraphLayout(), column))
  }, [])

  const autoFitColumn = useCallback(
    (column: GitGraphColumnKey) => {
      const currentRows = rowsRef.current
      const visibleRows: GitHistoryItemViewModel[] = []
      for (const virtualRow of virtualRowsRef.current) {
        const row = currentRows[virtualRow.index]
        if (row !== undefined) {
          visibleRows.push(row)
        }
      }
      const width = measureGitGraphColumnAutoFitWidth({
        column,
        container: scrollRef.current,
        visibleRows,
        currentDateWidth: resolvedWidthsRef.current.date,
        maxGraphWidth
      })
      setGitGraphLayout(
        applyGitGraphAutoFitColumn(getGitGraphLayout(), column, width, maxGraphWidth)
      )
    },
    [maxGraphWidth, scrollRef]
  )

  const detailsMaxWidth = computeGitGraphDetailsMaxWidth(bodyWidth)
  const effectiveDetailsWidth = clampGitGraphDetailsWidth(layout.details, detailsMaxWidth)

  const beginDetailsDrag = useCallback(() => {
    const current = getGitGraphLayout()
    const liveMax = computeGitGraphDetailsMaxWidth(bodyRef.current?.clientWidth ?? 0)
    detailsDragRef.current = {
      layout: current,
      startWidth: clampGitGraphDetailsWidth(current.details, liveMax),
      maxWidth: liveMax
    }
  }, [bodyRef])

  const draftDetailsDelta = useCallback((delta: number) => {
    const snapshot = detailsDragRef.current
    if (!snapshot) {
      return
    }
    setDraftLayout({
      ...snapshot.layout,
      details: clampGitGraphDetailsWidth(snapshot.startWidth - delta, snapshot.maxWidth)
    })
  }, [])

  const commitDetailsDelta = useCallback((delta: number) => {
    const snapshot = detailsDragRef.current
    detailsDragRef.current = null
    setDraftLayout(null)
    if (!snapshot) {
      return
    }
    const nextDetails = clampGitGraphDetailsWidth(snapshot.startWidth - delta, snapshot.maxWidth)
    if (nextDetails !== snapshot.startWidth) {
      setGitGraphLayout({ ...getGitGraphLayout(), details: nextDetails })
    }
  }, [])

  const cancelDetailsDrag = useCallback(() => {
    detailsDragRef.current = null
    setDraftLayout(null)
  }, [])

  const stepDetailsWidth = useCallback(
    (delta: number) => {
      const current = getGitGraphLayout()
      const liveMax = computeGitGraphDetailsMaxWidth(bodyRef.current?.clientWidth ?? 0)
      const currentEffective = clampGitGraphDetailsWidth(current.details, liveMax)
      const next = clampGitGraphDetailsWidth(currentEffective - delta, liveMax)
      if (next !== currentEffective) {
        setGitGraphLayout({ ...current, details: next })
      }
    },
    [bodyRef]
  )

  const resetDetailsWidth = useCallback(() => {
    setGitGraphLayout({ ...getGitGraphLayout(), details: GIT_GRAPH_DEFAULT_LAYOUT.details })
  }, [])

  return {
    resolvedWidths,
    columns,
    tableMinWidth,
    resizingColumn,
    dividerGuideX,
    beginColumnDrag,
    draftColumnDelta,
    commitColumnDelta,
    cancelColumnDrag,
    stepColumn,
    resetColumn,
    autoFitColumn,
    detailsMaxWidth,
    effectiveDetailsWidth,
    beginDetailsDrag,
    draftDetailsDelta,
    commitDetailsDelta,
    cancelDetailsDrag,
    stepDetailsWidth,
    resetDetailsWidth
  }
}
