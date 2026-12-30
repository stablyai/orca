import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import {
  hostStableKey,
  ownerKey,
  toStableCatalogRef
} from '../../../../../shared/automations/ownership/automation-owner-key'
import { resolveAutomationRunTarget } from '../runs/automation-run-open-target'
import {
  capturedAutomationOwner,
  capturedAutomationOwnerKey
} from '../hosts/automation-captured-owner'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { getWorktreePathBasenameFromId } from '../../../../../shared/worktree/id'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { buildExternalAutomationListEntries } from '../external/external-automation-list-entries'
import { externalAutomationScopeEntries } from '../external/external-automation-scope-gating'
import { externalAutomationUncheckedSummary } from '../external/external-automation-unchecked-hosts'
import { buildAutomationListViewItems, sortAutomationListViewItems } from './automation-list-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBots, usePausedBots } from '@/lib/bot-catalog'
import { useIntlLocale } from '@/i18n/use-translate'
import { automationListBotHost, withBotCopyNames, withPausedBots } from './automation-list-bot-host'
import { unscopedAutomationListRows } from './automation-list-row-identity'
import { useAutomationHostCatalog } from '../hosts/use-automation-host-catalog'
import { useAutomationListSearch } from './use-automation-list-search'
import { useScopedExternalAutomations } from '../external/use-scoped-external-automations'
import type { AutomationsPageLocalState } from '../use-automations-page-local-state'
import type { AutomationsPageStoreState } from '../use-automations-page-store-state'

/** Host-qualified rows, external scopes, selection, and list-search projection. */
export function useAutomationsPageListState({
  store,
  local
}: {
  store: Pick<AutomationsPageStoreState, 'repoMap' | 'worktreeMap' | 'selectedId' | 'setSelectedId'>
  local: Pick<
    AutomationsPageLocalState,
    | 'automations'
    | 'failedAuthorityKeys'
    | 'listSearchQuery'
    | 'listFilter'
    | 'listSort'
    | 'selectedRowKey'
    | 'selectedExternalKey'
    | 'selectedAutomationRuns'
    | 'workspaceNameCacheRef'
    | 'setSelectedAutomationRunPageId'
    | 'setSelectedRowKey'
    | 'setRunHistoryAcquisitionToken'
  >
}) {
  const intlLocale = useIntlLocale()
  const { repoMap, worktreeMap, selectedId, setSelectedId } = store
  const {
    automations,
    failedAuthorityKeys,
    listSearchQuery,
    listFilter,
    listSort,
    selectedRowKey,
    selectedExternalKey,
    selectedAutomationRuns,
    workspaceNameCacheRef,
    setSelectedAutomationRunPageId,
    setSelectedRowKey,
    setRunHistoryAcquisitionToken
  } = local
  const hostCatalog = useAutomationHostCatalog({ failedAuthorityKeys })
  const externalScopeEntries = useMemo(
    () => externalAutomationScopeEntries(hostCatalog.entries, hostCatalog.resolution),
    [hostCatalog.entries, hostCatalog.resolution]
  )
  const scopedExternal = useScopedExternalAutomations({
    scopeEntries: externalScopeEntries
  })
  const unscopedRows = useMemo(() => unscopedAutomationListRows(automations), [automations])
  const listedRows = hostCatalog.rows.answered ? hostCatalog.rows.rows : unscopedRows
  const pausedBots = usePausedBots()
  const rowsWithPauses = useMemo(
    () => withPausedBots(listedRows, pausedBots, hostCatalog.desktopAliasEnvironmentId),
    [hostCatalog.desktopAliasEnvironmentId, listedRows, pausedBots]
  )
  const copies = useAppStoreKey('settings', (settings) => settings?.agentCopies)
  const bots = useBots(Boolean(copies?.length), 'roster')
  const visibleRows = useMemo(
    () => withBotCopyNames(rowsWithPauses, bots, hostCatalog.desktopAliasEnvironmentId, copies),
    [rowsWithPauses, bots, hostCatalog.desktopAliasEnvironmentId, copies]
  )
  const capturedAutomationOwners = hostCatalog.rows.capturedOwners
  const botHostId = listFilter.bot?.hostId ?? null
  const botHost = useMemo(
    () =>
      botHostId === null
        ? null
        : automationListBotHost(botHostId, hostCatalog.desktopAliasEnvironmentId),
    [botHostId, hostCatalog.desktopAliasEnvironmentId]
  )
  const externalAutomationEntries = useMemo(
    () => buildExternalAutomationListEntries(scopedExternal.managers),
    [scopedExternal.managers]
  )
  const selectAutomationRow = useCallback(
    (rowKey: string | null): void => {
      const row = rowKey === null ? null : visibleRows.find((candidate) => candidate.key === rowKey)
      setRunHistoryAcquisitionToken((token) => token + 1)
      setSelectedAutomationRunPageId(null)
      setSelectedRowKey(row?.key ?? null)
      setSelectedId(row?.automation.id ?? null)
    },
    [
      setSelectedAutomationRunPageId,
      setSelectedId,
      setSelectedRowKey,
      setRunHistoryAcquisitionToken,
      visibleRows
    ]
  )
  const selectedExternal =
    externalAutomationEntries.find((entry) => entry.key === selectedExternalKey) ??
    // Why: a key that no longer resolves (job removed, history replay) must not open another job.
    (selectedExternalKey === null && visibleRows.length === 0
      ? (externalAutomationEntries[0] ?? null)
      : null)
  const selectedRow =
    selectedExternalKey === null && selectedExternal === null
      ? selectedId
        ? (visibleRows.find(
            (row) => row.key === selectedRowKey && row.automation.id === selectedId
          ) ??
          visibleRows.find((row) => row.automation.id === selectedId) ??
          null)
        : (visibleRows[0] ?? null)
      : null
  const selected = selectedRow?.automation ?? null
  const {
    isListSearchQueryTooLarge,
    filteredRows,
    filteredExternalAutomationEntries,
    hasListItems,
    hasFilteredListItems,
    searchCounts
  } = useAutomationListSearch({
    listSearchQuery,
    listFilter,
    botHost,
    rows: visibleRows,
    externalAutomationEntries,
    repoMap,
    worktreeMap
  })
  const runTargetFor = useCallback(
    (run: AutomationRun) => {
      const state = useAppStore.getState()
      const acquiredOwner = selectedAutomationRuns.capturedOwner?.owner
      const entry = acquiredOwner
        ? hostCatalog.entries.find(
            (candidate) => candidate.stableKey === hostStableKey(toStableCatalogRef(acquiredOwner))
          )
        : null
      const acquiredOwnerCurrent =
        !entry ||
        (entry.catalogState !== 'removed' &&
          (!entry.owner
            ? entry.catalogState === 'unhydrated'
            : !!acquiredOwner && ownerKey(entry.owner) === ownerKey(acquiredOwner)))
      const fresh =
        acquiredOwnerCurrent &&
        (!capturedAutomationOwners.has(selectedAutomationRuns.rowKey ?? '') ||
          selectedAutomationRuns.ownerKey ===
            capturedAutomationOwnerKey(
              capturedAutomationOwner(capturedAutomationOwners, selectedAutomationRuns.rowKey)
            ))
      const target = resolveAutomationRunTarget(
        fresh ? state : { ...state, worktreesByRepo: {}, folderWorkspaces: [] },
        run,
        fresh ? selectedAutomationRuns.authority : null
      )
      const catalogAuthority = target.catalogAuthority
      const workspaceCatalogHostId =
        catalogAuthority &&
        (catalogAuthority.kind === 'runtime'
          ? toRuntimeExecutionHostId(catalogAuthority.environmentId)
          : (canonicalExecutionHostId(run.runContext?.hostId) ??
            (acquiredOwner?.selector.kind === 'ssh'
              ? toSshExecutionHostId(acquiredOwner.selector.targetId)
              : LOCAL_EXECUTION_HOST_ID)))
      return { ...target, workspaceCatalogHostId }
    },
    [capturedAutomationOwners, hostCatalog.entries, selectedAutomationRuns]
  )
  const selectedAutomationRunsWithWorkspaceNames = useMemo(
    () =>
      selectedAutomationRuns.runs.map((run) => {
        if (!run.workspaceId || run.workspaceDisplayName?.trim()) {
          return run
        }
        const target = runTargetFor(run)
        const cacheKey = `${selectedAutomationRuns.rowKey}:${selectedAutomationRuns.ownerKey}:${run.id}`
        const displayName =
          target.worktree?.displayName ??
          workspaceNameCacheRef.current.get(cacheKey) ??
          getWorktreePathBasenameFromId(run.workspaceId)
        if (target.worktree?.displayName) {
          workspaceNameCacheRef.current.set(cacheKey, target.worktree.displayName)
        }
        return displayName?.trim() ? { ...run, workspaceDisplayName: displayName.trim() } : run
      }),
    [runTargetFor, selectedAutomationRuns, workspaceNameCacheRef]
  )
  const externalManagersUnchecked = useMemo(
    () => externalAutomationUncheckedSummary(scopedExternal.failures, hostCatalog.entries),
    [hostCatalog.entries, scopedExternal.failures]
  )
  // Pass locale into the sort memo because collation can change without row writes.
  const sortLocale = intlLocale
  const sortedListItems = useMemo(
    () =>
      sortAutomationListViewItems(
        buildAutomationListViewItems({
          rows: filteredRows,
          externalEntries: filteredExternalAutomationEntries
        }),
        listSort,
        sortLocale
      ),
    [filteredExternalAutomationEntries, filteredRows, listSort, sortLocale]
  )

  return {
    hostCatalog,
    externalScopeEntries,
    scopedExternal,
    unscopedRows,
    visibleRows,
    capturedAutomationOwners,
    externalAutomationEntries,
    externalManagersUnchecked,
    selectedExternal,
    selectedRow,
    selected,
    selectedAutomationRunsWithWorkspaceNames,
    runTargetFor,
    isListSearchQueryTooLarge,
    filteredRows,
    filteredExternalAutomationEntries,
    sortedListItems,
    hasListItems,
    hasFilteredListItems,
    searchCounts,
    selectAutomationRow
  }
}

export type AutomationsPageListState = ReturnType<typeof useAutomationsPageListState>
