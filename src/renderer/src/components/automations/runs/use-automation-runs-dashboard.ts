import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { ownerKey } from '../../../../../shared/automations/ownership/automation-owner-key'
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
  reloadToken
}: {
  enabled: boolean
  rows: readonly AutomationListRow[]
  context: AutomationDispatchContext
  legacyTarget: (row: AutomationListRow) => AutomationHostTarget | null
  authorityForRow: (row: AutomationListRow) => AutomationAuthorityRef
  reloadToken: number
}): DashboardState {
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
  const [state, setState] = useState<DashboardState>(EMPTY_STATE)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])
  // A session-only run write leaves the automation's updatedAt, so the key alone would miss it.
  const [runWrites, setRunWrites] = useState(0)
  useEffect(() => {
    if (!enabled) {
      return
    }
    return subscribeAutomationHostInvalidation((event) => {
      if (event.reason === 'run') {
        setRunWrites((count) => count + 1)
      }
    })
  }, [enabled])
  const [loadMoreToken, setLoadMoreToken] = useState(0)
  const loadMore = useCallback(() => setLoadMoreToken((token) => token + 1), [])
  // Clear disabled-session generations so re-entry never reuses old load-more cursors.
  const generationRef = useRef<{
    queryKey: string
    reloadToken: number
    runWrites: number
    loadMoreToken: number
  } | null>(null)

  useEffect(() => {
    if (!enabled) {
      generationRef.current = null
      return
    }
    const input = inputRef.current
    let cancelled = false
    const previous = generationRef.current
    const sameQuery =
      previous !== null &&
      previous.queryKey === queryKey &&
      previous.reloadToken === reloadToken &&
      stateRef.current.entries.length > 0
    // A run write refetches each first page in the background, keeping the pages already loaded.
    const refreshing = sameQuery && previous.runWrites !== runWrites
    const loadingMore = sameQuery && !refreshing && previous.loadMoreToken !== loadMoreToken
    generationRef.current = { queryKey, reloadToken, runWrites, loadMoreToken }
    const previousCursors = stateRef.current.nextCursors
    const runsByRowKey = new Map<string, AutomationRunsDashboardRun[]>()
    if (loadingMore || refreshing) {
      for (const entry of stateRef.current.entries) {
        const current = runsByRowKey.get(entry.row.key) ?? []
        current.push(entry.run)
        runsByRowKey.set(entry.row.key, current)
      }
    }
    const nextCursors = new Map<string, string>()
    if (!refreshing) {
      setState((current) =>
        loadingMore ? { ...current, loading: true } : { ...EMPTY_STATE, loading: true, loadMore }
      )
    }
    const failures: AutomationRunsDashboardFailure[] = loadingMore
      ? [...stateRef.current.failures]
      : []
    let nextIndex = 0
    const fetchNext = async (): Promise<void> => {
      while (!cancelled && nextIndex < input.rows.length) {
        const row = input.rows[nextIndex++]
        const cursor = loadingMore ? previousCursors.get(row.key) : undefined
        if (loadingMore && !cursor) {
          continue
        }
        const result = await dispatchAutomationRunHistoryPage(
          input.context,
          { rowKey: row.key, automationId: row.automation.id },
          { limit: RUNS_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
          async () => ({
            runs: await listAutomationRunsForTarget(
              input.legacyTarget(row) ?? { kind: 'local' },
              row.automation.id
            ),
            nextCursor: null
          }),
          input.authorityForRow(row)
        )
        if (result.ok) {
          const current = runsByRowKey.get(row.key) ?? []
          const fetched = result.value.runs.map(projectAutomationRunsDashboardRun)
          const fetchedIds = new Set(fetched.map((run) => run.id))
          const seen = new Set(current.map((run) => run.id))
          runsByRowKey.set(
            row.key,
            refreshing
              ? [...fetched, ...current.filter((run) => !fetchedIds.has(run.id))]
              : [...current, ...fetched.filter((run) => !seen.has(run.id))]
          )
          // A refreshed row with runs loaded keeps the cursor past its deepest loaded page.
          const next =
            refreshing && current.length > 0
              ? previousCursors.get(row.key)
              : result.value.nextCursor
          if (next) {
            nextCursors.set(row.key, next)
          }
        } else {
          // Retain cursors on failed pages so remaining history stays reachable through Load more.
          const kept = refreshing ? previousCursors.get(row.key) : cursor
          if (kept) {
            nextCursors.set(row.key, kept)
          }
          failures.push({ row, scope: getAutomationRunsScope(row), notice: result.notice })
        }
      }
    }
    void Promise.all(
      Array.from({ length: Math.min(FETCH_CONCURRENCY, input.rows.length) }, fetchNext)
    ).then(() => {
      if (!cancelled) {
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
  }, [enabled, loadMore, loadMoreToken, queryKey, reloadToken, runWrites])

  const currentEntries = useMemo(() => {
    const runsByRowKey = new Map<string, AutomationRunsDashboardRun[]>()
    for (const entry of state.entries) {
      const runs = runsByRowKey.get(entry.row.key) ?? []
      runs.push(entry.run)
      runsByRowKey.set(entry.row.key, runs)
    }
    return buildAutomationRunsDashboardEntries(rows, runsByRowKey)
  }, [rows, state.entries])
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
