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

const FETCH_CONCURRENCY = 4
// Fetch the persistence bound of 100 final runs per automation to keep summary cards complete without another scan.
const RUNS_PAGE_SIZE = 100

type DashboardState = {
  entries: ReturnType<typeof buildAutomationRunsDashboardEntries>
  failures: AutomationRunsDashboardFailure[]
  loading: boolean
  nextCursors: ReadonlyMap<string, string>
  hasMore: boolean
}

type HistoryRequest = { kind: 'more' } | { kind: 'retry'; rowKey: string }

const EMPTY_STATE: DashboardState = {
  entries: [],
  failures: [],
  loading: false,
  nextCursors: new Map(),
  hasMore: false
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
}) {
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
  const [request, setRequest] = useState<HistoryRequest | null>(null)
  const loadMore = useCallback(() => {
    if (!stateRef.current.loading && stateRef.current.hasMore) {
      setRequest({ kind: 'more' })
    }
  }, [])
  const retryFailure = useCallback((rowKey: string) => {
    const current = stateRef.current
    if (
      !current.loading &&
      current.failures.some(
        (failure) => failure.row.key === rowKey && failure.notice.recovery === 'retry'
      )
    ) {
      setRequest({ kind: 'retry', rowKey })
    }
  }, [])
  const generationRef = useRef<{
    queryKey: string
    reloadToken: number
    request: HistoryRequest | null
  } | null>(null)

  useEffect(() => {
    if (!enabled) {
      generationRef.current = null
      return
    }
    const input = inputRef.current
    let cancelled = false
    const previous = generationRef.current
    const incremental =
      request !== null &&
      previous?.queryKey === queryKey &&
      previous.reloadToken === reloadToken &&
      previous.request !== request
    generationRef.current = { queryKey, reloadToken, request }

    const snapshot = incremental ? stateRef.current : EMPTY_STATE
    const runsByRowKey = collectRunsByRow(snapshot.entries)
    const nextCursors = new Map(snapshot.nextCursors)
    const failures = new Map(snapshot.failures.map((failure) => [failure.row.key, failure]))
    const requestedRows = !incremental
      ? input.rows
      : input.rows.filter((row) =>
          request.kind === 'more'
            ? nextCursors.has(row.key)
            : row.key === request.rowKey && failures.has(row.key)
        )
    setState({ ...snapshot, loading: true })
    let nextIndex = 0
    const fetchNext = async (): Promise<void> => {
      while (!cancelled && nextIndex < requestedRows.length) {
        const row = requestedRows[nextIndex++]
        const cursor = nextCursors.get(row.key)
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
          failures.delete(row.key)
          nextCursors.delete(row.key)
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
          // Keep this page's cursor, including a missing cursor for an initial-page retry.
          failures.set(row.key, { row, scope: getAutomationRunsScope(row), notice: result.notice })
        }
      }
    }
    void Promise.all(
      Array.from({ length: Math.min(FETCH_CONCURRENCY, requestedRows.length) }, fetchNext)
    ).then(() => {
      if (!cancelled) {
        setState({
          entries: buildAutomationRunsDashboardEntries(input.rows, runsByRowKey),
          failures: [...failures.values()],
          loading: false,
          nextCursors,
          hasMore: nextCursors.size > 0
        })
      }
    })
    return () => {
      cancelled = true
    }
  }, [enabled, request, queryKey, reloadToken])

  const currentEntries = useMemo(
    () => buildAutomationRunsDashboardEntries(rows, collectRunsByRow(state.entries)),
    [rows, state.entries]
  )
  const currentFailures = useMemo(() => {
    const failuresByKey = new Map(state.failures.map((failure) => [failure.row.key, failure]))
    return rows.flatMap((row) => {
      const failure = failuresByKey.get(row.key)
      return failure ? [{ ...failure, row }] : []
    })
  }, [rows, state.failures])
  return enabled
    ? { ...state, entries: currentEntries, failures: currentFailures, loadMore, retryFailure }
    : { ...EMPTY_STATE, loadMore, retryFailure }
}

function collectRunsByRow(entries: DashboardState['entries']) {
  const runsByRowKey = new Map<string, AutomationRunsDashboardRun[]>()
  for (const { row, run } of entries) {
    const runs = runsByRowKey.get(row.key) ?? []
    runs.push(run)
    runsByRowKey.set(row.key, runs)
  }
  return runsByRowKey
}
