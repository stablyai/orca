import { useDeferredValue, useEffect, useMemo, useRef } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import { resolveAutomationListSearchQuery } from './automation-list-search-query'
import type { AutomationListRow } from './automation-list-row-identity'
import {
  buildAutomationListSearchRowFingerprint,
  buildAutomationListSearchRows,
  buildAutomationSearchRowSources,
  buildExternalAutomationSearchRowSources,
  matchAutomationListSearchRowKeys,
  type AutomationListSearchRow,
  type AutomationListSearchRowSource,
  type AutomationWorkspaceNameLookup
} from './automation-list-search-rows'
import type { ExternalAutomationListEntry } from '../external/external-automation-list-entries'
import {
  filterAutomationListRows,
  filterExternalAutomationListEntries,
  listedAutomationRows,
  type AutomationListFilter,
  type AutomationListViewItem
} from './automation-list-view'
import { findAutomationListSelectionIndex } from './automation-list-keyboard-navigation'
import type { AutomationListBotHost } from './automation-list-bot-host'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'

/** Counts the empty-state view consumes, so it never recomputes what search already knows. */
export type AutomationListSearchCounts = {
  hostRowCount: number
  visibleRowCount: number
  searchActive: boolean
}

/** Cache by capped search-content fingerprint so equivalent refresh arrays do not rebuild indexes; array-identity useMemo cannot express this. */
function useAutomationSearchRows(
  sources: AutomationListSearchRowSource[]
): AutomationListSearchRow[] {
  const fingerprint = useMemo(() => buildAutomationListSearchRowFingerprint(sources), [sources])
  const cacheRef = useRef<{ fingerprint: string; rows: AutomationListSearchRow[] } | null>(null)
  if (!cacheRef.current || cacheRef.current.fingerprint !== fingerprint) {
    cacheRef.current = { fingerprint, rows: buildAutomationListSearchRows(sources) }
  }
  return cacheRef.current.rows
}

/** Aligns detail/highlight with the first displayed match when search hides the selection; no matches keep it. */
export function useAutomationSearchSelection({
  searchActive,
  visibleItems,
  selectedRowKey,
  selectedExternalKey,
  selectAutomationRow,
  selectExternalKey,
  onAutoSelect
}: {
  searchActive: boolean
  /** Final display order, after sort and grouping. */
  visibleItems: readonly Pick<AutomationListViewItem, 'id' | 'kind'>[]
  /** The row currently on screen, not the bare id: two hosts can hold that id. */
  selectedRowKey: string | null
  selectedExternalKey: string | null
  selectAutomationRow: (rowKey: string | null) => void
  selectExternalKey: (externalKey: string | null) => void
  /** Called just before search replaces a selection that left the results. */
  onAutoSelect?: () => void
}): void {
  useEffect(() => {
    if (!searchActive) {
      return
    }
    if (findAutomationListSelectionIndex(visibleItems, selectedRowKey, selectedExternalKey) >= 0) {
      return
    }
    const first = visibleItems[0]
    if (!first) {
      return
    }
    onAutoSelect?.()
    if (first.kind === 'local') {
      if (selectedExternalKey !== null) {
        selectExternalKey(null)
      }
      if (selectedRowKey !== first.id) {
        selectAutomationRow(first.id)
      }
      return
    }
    if (selectedExternalKey !== first.id) {
      selectExternalKey(first.id)
    }
  }, [
    searchActive,
    visibleItems,
    selectAutomationRow,
    selectExternalKey,
    onAutoSelect,
    selectedExternalKey,
    selectedRowKey
  ])
}

export function useAutomationListSearch({
  listSearchQuery,
  listFilter,
  botHost = null,
  rows: catalogRows,
  externalAutomationEntries: hostExternalEntries,
  repoMap,
  worktreeMap,
  needsMigration
}: {
  listSearchQuery: string
  /** Applied before the query; the host counts stay what the host has, so an emptied view names the filter. */
  listFilter: AutomationListFilter
  /** Where a bot filter's automations are listed; see `automationListBotHost`. */
  botHost?: AutomationListBotHost | null
  rows: readonly AutomationListRow[]
  externalAutomationEntries: readonly ExternalAutomationListEntry[]
  repoMap: ReadonlyMap<string, Repo>
  worktreeMap?: AutomationWorkspaceNameLookup
  needsMigration?: (row: AutomationListRow) => boolean
}): {
  isListSearchQueryTooLarge: boolean
  filteredRows: readonly AutomationListRow[]
  filteredExternalAutomationEntries: readonly ExternalAutomationListEntry[]
  hasListItems: boolean
  hasFilteredListItems: boolean
  searchCounts: AutomationListSearchCounts
} {
  // Defer matching so index scans cannot delay input/caret; only normalized active queries search.
  const deferredListSearchQuery = useDeferredValue(listSearchQuery)
  const liveListSearchResolution = useMemo(
    () => resolveAutomationListSearchQuery(listSearchQuery),
    [listSearchQuery]
  )
  const deferredListSearchResolution = useMemo(
    () => resolveAutomationListSearchQuery(deferredListSearchQuery),
    [deferredListSearchQuery]
  )
  // Report oversized pastes from live input while filtering follows deferred resolution.
  const isListSearchQueryTooLarge = liveListSearchResolution.status === 'too_large'
  // Why: null means search must not run (empty, whitespace, or too large).
  const activeListSearchQuery =
    deferredListSearchResolution.status === 'active' ? deferredListSearchResolution.query : null
  const isListSearchActive = activeListSearchQuery !== null
  const hostRows = useMemo(() => listedAutomationRows(catalogRows), [catalogRows])
  const rows = useMemo(
    () => filterAutomationListRows(hostRows, listFilter, { botHost }),
    [botHost, hostRows, listFilter]
  )
  const externalAutomationEntries = useMemo(
    () => filterExternalAutomationListEntries(hostExternalEntries, listFilter),
    [hostExternalEntries, listFilter]
  )

  const repos = useAppStoreKey('repos')
  const agentsVersion = useHostStructuredAgentsVersion()
  const automationSearchSources = useMemo(
    () =>
      recomputeOn([agentsVersion], () =>
        buildAutomationSearchRowSources(rows, { repos, repoMap, worktreeMap, needsMigration })
      ),
    [rows, repos, repoMap, worktreeMap, needsMigration, agentsVersion]
  )
  const automationSearchRows = useAutomationSearchRows(automationSearchSources)

  const externalAutomationSearchSources = useMemo(
    () => buildExternalAutomationSearchRowSources(externalAutomationEntries),
    [externalAutomationEntries]
  )
  const externalAutomationSearchRows = useAutomationSearchRows(externalAutomationSearchSources)

  // Match only on normalized query/search-content changes, ignoring clock/next-run/usage refreshes.
  const filteredRowKeys = useMemo(
    (): readonly string[] | null =>
      activeListSearchQuery === null
        ? null
        : matchAutomationListSearchRowKeys(automationSearchRows, activeListSearchQuery),
    [activeListSearchQuery, automationSearchRows]
  )

  const filteredExternalAutomationKeys = useMemo(
    (): readonly string[] | null =>
      activeListSearchQuery === null
        ? null
        : matchAutomationListSearchRowKeys(externalAutomationSearchRows, activeListSearchQuery),
    [activeListSearchQuery, externalAutomationSearchRows]
  )

  const filteredRows = useMemo((): readonly AutomationListRow[] => {
    if (filteredRowKeys === null) {
      return rows
    }
    if (filteredRowKeys.length === 0) {
      return []
    }
    // Use authority-qualified row keys; bare IDs would drop one host’s copy and duplicate another.
    const byKey = new Map(rows.map((row) => [row.key, row]))
    const next: AutomationListRow[] = []
    for (const key of filteredRowKeys) {
      const row = byKey.get(key)
      if (row) {
        next.push(row)
      }
    }
    return next
  }, [rows, filteredRowKeys])

  const filteredExternalAutomationEntries = useMemo((): readonly ExternalAutomationListEntry[] => {
    if (filteredExternalAutomationKeys === null) {
      return externalAutomationEntries
    }
    if (filteredExternalAutomationKeys.length === 0) {
      return []
    }
    const byKey = new Map(externalAutomationEntries.map((entry) => [entry.key, entry]))
    const next: ExternalAutomationListEntry[] = []
    for (const key of filteredExternalAutomationKeys) {
      const entry = byKey.get(key)
      if (entry) {
        next.push(entry)
      }
    }
    return next
  }, [externalAutomationEntries, filteredExternalAutomationKeys])

  const hostRowCount = hostRows.length + hostExternalEntries.length
  const visibleRowCount = filteredRows.length + filteredExternalAutomationEntries.length

  return {
    isListSearchQueryTooLarge,
    filteredRows,
    filteredExternalAutomationEntries,
    hasListItems: hostRowCount > 0,
    hasFilteredListItems: visibleRowCount > 0,
    searchCounts: { hostRowCount, visibleRowCount, searchActive: isListSearchActive }
  }
}
