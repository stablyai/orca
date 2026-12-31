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
  const [loadMoreToken, setLoadMoreToken] = useState(0)
  const loadMore = useCallback(() => setLoadMoreToken((token) => token + 1), [])
  // Clear disabled-session generations so re-entry never reuses old load-more cursors.
  const generationRef = useRef<{
    queryKey: string
    reloadToken: number
    loadMoreToken: number
  } | null>(null)

  useEffect(() => {
    if (!enabled) {
      generationRef.current = null
      // Why: re-entry shows these entries until its reload starts; they must not count as loaded.
      setState((current) => (current.loading ? current : { ...current, loading: true }))
      return
    }
    const input = inputRef.current
    let cancelled = false
    const previous = generationRef.current
    const loadingMore =
      previous !== null &&
      previous.queryKey === queryKey &&
      previous.reloadToken === reloadToken &&
      previous.loadMoreToken !== loadMoreToken &&
      stateRef.current.entries.length > 0
    generationRef.current = { queryKey, reloadToken, loadMoreToken }
    const runsByRowKey = new Map<string, AutomationRunsDashboardRun[]>()
    if (loadingMore) {
      for (const entry of stateRef.current.entries) {
        const current = runsByRowKey.get(entry.row.key) ?? []
        current.push(entry.run)
        runsByRowKey.set(entry.row.key, current)
      }
    }
    const nextCursors = new Map<string, string>()
    setState((current) =>
      loadingMore ? { ...current, loading: true } : { ...EMPTY_STATE, loading: true, loadMore }
    )
    const failures = new Map(
      (loadingMore ? stateRef.current.failures : []).map((failure) => [failure.row.key, failure])
    )
    let nextIndex = 0
    const fetchNext = async (): Promise<void> => {
      while (!cancelled && nextIndex < input.rows.length) {
        const row = input.rows[nextIndex++]
        const cursor = loadingMore ? stateRef.current.nextCursors.get(row.key) : undefined
        if (loadingMore && !cursor) {
          continue
        }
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
        if (result.ok) {
          failures.delete(row.key)
          const current = runsByRowKey.get(row.key) ?? []
          const seen = new Set(current.map((run) => run.id))
          runsByRowKey.set(row.key, [
            ...current,
            ...result.value.runs
              .filter((run) => !seen.has(run.id))
              .map(projectAutomationRunsDashboardRun)
          ])
          if (result.value.nextCursor) {
            nextCursors.set(row.key, result.value.nextCursor)
          }
        } else {
          // Retain cursors on failed pages so remaining history stays reachable through Load more.
          if (cursor) {
            nextCursors.set(row.key, cursor)
          }
          failures.set(row.key, { row, scope: getAutomationRunsScope(row), notice: result.notice })
        }
      }
    }
    void Promise.all(
      Array.from({ length: Math.min(FETCH_CONCURRENCY, input.rows.length) }, fetchNext)
    ).then(() => {
      if (!cancelled) {
        // The page clock ticks once a minute; summary counts would skip runs newer than its last tick.
        setRelativeNow(Date.now())
        setState({
          entries: buildAutomationRunsDashboardEntries(input.rows, runsByRowKey),
          failures: [...failures.values()],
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
  }, [enabled, loadMore, loadMoreToken, queryKey, reloadToken, setRelativeNow])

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
