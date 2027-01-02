import { RailPageScroll } from '@/components/rail-page/RailPage'
import { Button } from '@/components/ui/button'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  LIST_TABLE_SCROLL_EDGE_SENTINEL_CLASS,
  LIST_TABLE_SPAN_TRACKS_CLASS
} from '@/lib/list-interaction/list-table-layout'
import { useScrolledUnder } from '@/lib/list-interaction/use-scrolled-under'
import { useTranslate } from '@/i18n/use-translate'
import type { Worktree } from '#shared/worktree/types'
import type { AutomationRunsDashboardEntry } from './automation-runs-dashboard-model'
import { isAutomationRunFolded } from './automation-run-occurrences'
import {
  AUTOMATION_RUN_OCCURRENCE_LINE_PX,
  AUTOMATION_RUNS_DASHBOARD_GRID_CLASS,
  AutomationRunTableCells,
  AutomationRunTableHeaderCells
} from './AutomationRunTableCells'
import { useRevealAutomationRun } from './use-reveal-automation-run'
import { automationRunFocusKey } from './automations-reveal-run'

const RUN_ROW_HEIGHT_PX = 59
const RUN_ROW_OVERSCAN = 10
const RUNS_VIEWPORT_INITIAL_RECT = { width: 1024, height: 600 }

export function AutomationRunsTable({
  entries,
  scrollLeftRef,
  hasLoadedRuns,
  historyUnavailable,
  loading,
  hasMore,
  onLoadMore,
  onOpenRun,
  worktreeForRun
}: {
  entries: readonly AutomationRunsDashboardEntry[]
  /** Sideways position, kept by the page across the remount a filter change causes. */
  scrollLeftRef: React.RefObject<number>
  hasLoadedRuns: boolean
  /** Every history read in scope failed; the page's warning already says so. */
  historyUnavailable: boolean
  loading: boolean
  hasMore: boolean
  onLoadMore: () => void
  onOpenRun: (entry: AutomationRunsDashboardEntry) => void
  /** The live workspace a run launched, or a stand-in while only its paired owner can open it. */
  worktreeForRun: (entry: AutomationRunsDashboardEntry) => Pick<Worktree, 'displayName'> | null
}): React.JSX.Element {
  const t = useTranslate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const loadMoreRequestedRef = useRef(false)
  const [sentinel, scrolledUnder] = useScrolledUnder()
  useEffect(() => {
    if (!loading) {
      loadMoreRequestedRef.current = false
    }
  }, [loading])
  const requestMore = (): void => {
    if (!hasMore || loading || loadMoreRequestedRef.current) {
      return
    }
    loadMoreRequestedRef.current = true
    onLoadMore()
  }
  useLayoutEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = scrollLeftRef.current
    }
  }, [scrollLeftRef])
  const hasEntries = entries.length > 0
  useLayoutEffect(() => {
    const rows = rowsRef.current
    const scrollElement = scrollRef.current
    if (!hasEntries || !rows || !scrollElement) {
      return
    }
    const measure = (): void => {
      const next = Math.round(
        rows.getBoundingClientRect().top -
          scrollElement.getBoundingClientRect().top +
          scrollElement.scrollTop
      )
      setScrollMargin((current) => (current === next ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined' || !headerRef.current) {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(headerRef.current)
    return () => observer.disconnect()
  }, [hasEntries])
  const estimateRunRowSize = useCallback(
    (index: number): number => {
      const run = entries[index]?.run
      return run && isAutomationRunFolded(run)
        ? RUN_ROW_HEIGHT_PX + AUTOMATION_RUN_OCCURRENCE_LINE_PX
        : RUN_ROW_HEIGHT_PX
    },
    [entries]
  )
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateRunRowSize,
    overscan: RUN_ROW_OVERSCAN,
    initialRect: RUNS_VIEWPORT_INITIAL_RECT,
    getItemKey: useCallback((index: number) => entries[index]?.key ?? index, [entries]),
    scrollMargin,
    scrollPaddingStart: scrollMargin,
    useFlushSync: false
  })
  useRevealAutomationRun(
    // Why: the same run id can appear under two hosts; the qualified key picks the right row.
    (runId, runKey) =>
      entries.findIndex((entry) =>
        runKey
          ? automationRunFocusKey(entry.row.key, entry.run.id) === runKey
          : entry.run.id === runId
      ),
    (index) => virtualizer.scrollToIndex(index, { align: 'auto' })
  )

  return (
    <div className="flex min-h-[15rem] flex-1 flex-col overflow-hidden">
      <RailPageScroll
        ref={scrollRef}
        className="scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-auto"
        onScroll={(event) => {
          const { clientHeight, scrollHeight, scrollLeft, scrollTop } = event.currentTarget
          scrollLeftRef.current = scrollLeft
          const nearEnd = scrollHeight - scrollTop - clientHeight < RUN_ROW_HEIGHT_PX * 10
          // Why: restoring the sideways position also fires a scroll, which must not load history.
          if (scrollTop > 0 && nearEnd) {
            requestMore()
          }
        }}
      >
        <div ref={sentinel} aria-hidden className={LIST_TABLE_SCROLL_EDGE_SENTINEL_CLASS} />
        <div
          ref={headerRef}
          data-scrolled-under={scrolledUnder ? '' : undefined}
          className={cn(
            AUTOMATION_RUNS_DASHBOARD_GRID_CLASS,
            'sticky top-0 z-10 shrink-0 border-b border-transparent bg-background data-[scrolled-under]:border-border/60 rail-page-row-gutter py-2 text-2xs font-semibold uppercase tracking-wider text-muted-foreground'
          )}
        >
          <AutomationRunTableHeaderCells withAutomation />
        </div>
        {loading && entries.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('auto.components.automations.AutomationRunsDashboard.loading', 'Loading runs…')}
          </div>
        ) : entries.length === 0 && historyUnavailable ? (
          <div className="min-h-0 flex-1" />
        ) : entries.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
            <div className="text-sm font-medium">
              {hasLoadedRuns
                ? t(
                    'auto.components.automations.AutomationRunsDashboard.noLoadedMatches',
                    'No matches in loaded runs'
                  )
                : t('auto.components.automations.AutomationRunsDashboard.noRuns', 'No runs yet')}
            </div>
            {!hasLoadedRuns && (
              <div className="text-xs text-muted-foreground">
                {t(
                  'auto.components.automations.AutomationRunsDashboard.emptyDescription',
                  'Runs appear here after an automation is triggered.'
                )}
              </div>
            )}
          </div>
        ) : (
          <div
            ref={rowsRef}
            className="relative w-full shrink-0"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const entry = entries[virtualRow.index]
              if (!entry) {
                return null
              }
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className={cn(
                    'absolute left-0 top-0 border-b border-border/50',
                    LIST_TABLE_SPAN_TRACKS_CLASS
                  )}
                  style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
                >
                  <button
                    type="button"
                    data-testid="automation-runs-row"
                    data-automation-run-id={entry.run.id}
                    data-automation-run-key={automationRunFocusKey(entry.row.key, entry.run.id)}
                    className={cn(
                      AUTOMATION_RUNS_DASHBOARD_GRID_CLASS,
                      'items-center rail-page-row-gutter py-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50'
                    )}
                    onClick={() => onOpenRun(entry)}
                  >
                    <AutomationRunTableCells
                      run={entry.run}
                      automationName={entry.row.automation.name}
                      worktree={entry.run.workspaceId ? worktreeForRun(entry) : null}
                    />
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {hasMore && (
          <div className="flex shrink-0 justify-center px-3 py-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={requestMore}
            >
              {t('auto.components.automations.AutomationRunsDashboard.loadMore', 'Load more runs')}
            </Button>
          </div>
        )}
      </RailPageScroll>
    </div>
  )
}
