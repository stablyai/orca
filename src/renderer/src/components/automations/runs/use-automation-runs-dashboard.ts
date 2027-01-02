import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationAuthorityRef } from '#shared/automations/ownership/automation-owner-ref'
import { ownerKey } from '#shared/automations/ownership/automation-owner-key'
import {
  capturedAutomationOwner,
  capturedAutomationOwnerKey
} from '../hosts/automation-captured-owner'
import {
  getAutomationHostTargetKey,
  listAutomationRunsForTarget,
  type AutomationHostTarget
} from '../hosts/automation-host-client'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import {
  dispatchAutomationRunHistoryPage,
  type AutomationDispatchContext
} from '../hosts/automation-row-action-dispatch'
import {
  buildAutomationRunsDashboardEntries,
  getAutomationRunsScope,
  projectAutomationRunsDashboardRun,
  type AutomationRunsDashboardRun,
  type AutomationRunsDashboardFailure
} from './automation-runs-dashboard-model'
import { subscribeAutomationHostInvalidation } from '../hosts/automation-host-invalidation-window-events'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'

const FETCH_CONCURRENCY = 4
// Fetch the persistence bound of 100 final runs per automation to keep summary cards complete without another scan.
const RUNS_PAGE_SIZE = 100

type DashboardState = {
  entries: ReturnType<typeof buildAutomationRunsDashboardEntries>
  failures: AutomationRunsDashboardFailure[]
  loading: boolean
  nextCursors: ReadonlyMap<string, string>
  hasMore: boolean
  loadMore: () => void
}

const EMPTY_STATE: DashboardState = {
  entries: [],
  failures: [],
  loading: false,
  nextCursors: new Map(),
  hasMore: false,
  loadMore: () => undefined
}

export function useAutomationRunsDashboard({
  enabled,
  rows,
  context,
  legacyTarget,
  authorityForRow,
  reloadToken,
  setRelativeNow
}: {
  enabled: boolean
  rows: readonly AutomationListRow[]
  context: AutomationDispatchContext
  legacyTarget: (row: AutomationListRow) => AutomationHostTarget | null
  authorityForRow: (row: AutomationListRow) => AutomationAuthorityRef
  reloadToken: number
  setRelativeNow: (now: number) => void
}): DashboardState {
  const t = useTranslate()
  const inputRef = useRef({ rows, context, legacyTarget, authorityForRow })
  useEffect(() => {
    inputRef.current = { rows, context, legacyTarget, authorityForRow }
  }, [authorityForRow, context, legacyTarget, rows])
  // Key the full request: pairing revisions and uncaptured fallback-target changes invalidate existing entries/cursors.
  const queryKey = useMemo(
    () =>
      rows
        .map((row) =>
          [
            row.key,
            row.automation.updatedAt,
            capturedAutomationOwnerKey(capturedAutomationOwner(context.capturedOwners, row.key)),
            ownerKey({ authority: authorityForRow(row), selector: { kind: 'self' } }),
            getAutomationHostTargetKey(legacyTarget(row) ?? { kind: 'local' })
          ].join(':')
        )
        .join('|'),
    [authorityForRow, context.capturedOwners, legacyTarget, rows]
  )
  const [state, setState] = useState<DashboardState>({ ...EMPTY_STATE, loading: true })
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])
  // A session-only run write leaves the automation's updatedAt, so the key alone would miss it.
  const [runWrites, setRunWrites] = useState(0)
  // A write during a load refreshes once it commits, so a busy automation can't keep restarting it.
  const loadingRef = useRef(false)
  const writtenWhileLoadingRef = useRef(false)
  useEffect(() => {
    if (!enabled) {
      return
    }
    return subscribeAutomationHostInvalidation((event) => {
      const { rows: shown, authorityForRow: authorityOf } = inputRef.current
      const changed = automationAuthorityCatalogKey(event.authority)
      // Another host's run writes leave every shown row's history as it was.
      if (
        event.reason !== 'run' ||
        !shown.some((row) => automationAuthorityCatalogKey(authorityOf(row)) === changed)
      ) {
        return
      }
      if (loadingRef.current) {
        writtenWhileLoadingRef.current = true
      } else {
        setRunWrites((count) => count + 1)
      }
    })
  }, [enabled])
  const [loadMoreToken, setLoadMoreToken] = useState(0)
  const loadMore = useCallback(() => setLoadMoreToken((token) => token + 1), [])
  // What the shown entries were loaded for, set only when a load commits: a load another one cancels leaves its
  // intent (a run write's refresh, a Load more) pending, so the next load still does it.
  const committedRef = useRef<{
    queryKey: string
    reloadToken: number
    loadMoreToken: number
    pagesByRowKey: ReadonlyMap<string, number>
  } | null>(null)

  useEffect(() => {
    if (!enabled) {
      // Re-entry never reuses old load-more cursors.
      committedRef.current = null
      loadingRef.current = false
      // Why: re-entry shows these entries until its reload starts; they must not count as loaded.
      setState((current) => (current.loading ? current : { ...current, loading: true }))
      return
    }
    const input = inputRef.current
    // This load reads every shown page afresh, so writes before it need no refresh of their own.
    loadingRef.current = true
    writtenWhileLoadingRef.current = false
    let cancelled = false
    const committed = committedRef.current
    const sameQuery =
      committed !== null && committed.queryKey === queryKey && committed.reloadToken === reloadToken
    const loadingMore = sameQuery && committed.loadMoreToken !== loadMoreToken
    // Every load reads each row from its newest run through as many pages as it shows (one more for Load more),
    // so a run write refreshes every loaded run and the cursor always follows the last page read.
    const previous = sameQuery ? stateRef.current : EMPTY_STATE
    const shownPages = (rowKey: string): number =>
      (sameQuery ? committed.pagesByRowKey.get(rowKey) : undefined) ?? 1
    const pagesByRowKey = new Map<string, number>()
    for (const row of input.rows) {
      const extra = loadingMore && previous.nextCursors.has(row.key) ? 1 : 0
      pagesByRowKey.set(row.key, shownPages(row.key) + extra)
    }
    const previousRuns = new Map<string, AutomationRunsDashboardRun[]>()
    for (const entry of previous.entries) {
      previousRuns.set(entry.row.key, [...(previousRuns.get(entry.row.key) ?? []), entry.run])
    }
    if (!sameQuery || loadingMore) {
      setState((current) =>
        sameQuery ? { ...current, loading: true } : { ...EMPTY_STATE, loading: true, loadMore }
      )
    }
    const runsByRowKey = new Map<string, AutomationRunsDashboardRun[]>()
    const nextCursors = new Map<string, string>()
    const failures: AutomationRunsDashboardFailure[] = []
    let nextIndex = 0
    const fetchRow = async (row: AutomationListRow): Promise<void> => {
      const runs: AutomationRunsDashboardRun[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < (pagesByRowKey.get(row.key) ?? 1) && !cancelled; page++) {
        const result = await dispatchAutomationRunHistoryPage(
          input.context,
          { rowKey: row.key, automationId: row.automation.id },
          { limit: RUNS_PAGE_SIZE, omitOutput: true, ...(cursor ? { cursor } : {}) },
          async () => ({
            runs: await listAutomationRunsForTarget(
              input.legacyTarget(row) ?? { kind: 'local' },
              row.automation.id
            ),
            nextCursor: null
          }),
          input.authorityForRow(row)
        )
        if (!result.ok) {
          // The row keeps what it showed, and its cursor, so the rest stays reachable through Load more.
          runsByRowKey.set(row.key, previousRuns.get(row.key) ?? [])
          const kept = previous.nextCursors.get(row.key)
          if (kept) {
            nextCursors.set(row.key, kept)
          }
          pagesByRowKey.set(row.key, shownPages(row.key))
          failures.push({ row, scope: getAutomationRunsScope(row), notice: result.notice })
          return
        }
        for (const run of result.value.runs.map(projectAutomationRunsDashboardRun)) {
          if (!seen.has(run.id)) {
            seen.add(run.id)
            runs.push(run)
          }
        }
        cursor = result.value.nextCursor ?? undefined
        if (!cursor) {
          break
        }
      }
      runsByRowKey.set(row.key, runs)
      if (cursor) {
        nextCursors.set(row.key, cursor)
      }
    }
    const fetchNext = async (): Promise<void> => {
      while (!cancelled && nextIndex < input.rows.length) {
        await fetchRow(input.rows[nextIndex++])
      }
    }
    void Promise.all(
      Array.from({ length: Math.min(FETCH_CONCURRENCY, input.rows.length) }, fetchNext)
    ).then(() => {
      if (!cancelled) {
        loadingRef.current = false
        if (writtenWhileLoadingRef.current) {
          writtenWhileLoadingRef.current = false
          setRunWrites((count) => count + 1)
        }
        committedRef.current = { queryKey, reloadToken, loadMoreToken, pagesByRowKey }
        // The page clock ticks once a minute; summary counts would skip runs newer than its last tick.
        setRelativeNow(Date.now())
        setState({
          entries: buildAutomationRunsDashboardEntries(input.rows, runsByRowKey),
          failures,
          loading: false,
          nextCursors,
          hasMore: nextCursors.size > 0,
          loadMore
        })
      }
    })
    return () => {
      cancelled = true
    }
  }, [enabled, loadMore, loadMoreToken, queryKey, reloadToken, runWrites, setRelativeNow])

  const currentEntries = useMemo(() => {
    const runsByRowKey = new Map<string, AutomationRunsDashboardRun[]>()
    for (const entry of state.entries) {
      const runs = runsByRowKey.get(entry.row.key) ?? []
      runs.push(entry.run)
      runsByRowKey.set(entry.row.key, runs)
    }
    return buildAutomationRunsDashboardEntries(rows, runsByRowKey, t)
  }, [rows, state.entries, t])
  const currentFailures = useMemo(() => {
    const rowsByKey = new Map(rows.map((row) => [row.key, row]))
    return state.failures.map((failure) => ({
      ...failure,
      row: rowsByKey.get(failure.row.key) ?? failure.row
    }))
  }, [rows, state.failures])
  return enabled
    ? { ...state, entries: currentEntries, failures: currentFailures, loadMore }
    : { ...EMPTY_STATE, loadMore }
}
