import type { SetupTrustMismatch } from '#shared/worktree/create-types'
import type { RuntimeEnvironmentSshBucket } from '../../../store/slices/ssh/runtime-environment-ssh'
import React, { useRef } from 'react'
import { CollapsePresence } from '@/components/ui/collapse'
import { RailPageBody, RAIL_PAGE_GUTTER_X, RailPageScroll } from '@/components/rail-page/RailPage'
import { RailPageToolbar } from '@/components/rail-page/RailPageToolbar'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type {
  ExternalAutomationAction,
  ExternalAutomationJob,
  ExternalAutomationManager
} from '#shared/automations/external/external-automation'

import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AutomationRowAction } from '../hosts/automation-captured-owner'
import type { AutomationHostTarget } from '../hosts/automation-host-client'
import {
  createAutomationListEnterHandler,
  getAutomationListArrowNavigationTarget,
  type AutomationListArrowKey
} from './automation-list-keyboard-navigation'
import type { AutomationListRow } from './automation-list-row-identity'
import type { AutomationPaneTab } from '../automation-page-state'
import { AutomationListFilterPills } from './AutomationListFilterMenu'
import {
  isAutomationListFilterActive,
  type AutomationListFilter,
  type AutomationListSort,
  type AutomationListSortField,
  type AutomationListViewItem
} from './automation-list-view'
import {
  type AutomationHostFilter,
  automationHostFilterStableKey
} from '#shared/automations/ownership/automation-host-filter'
import type { AutomationTemplate } from '../authoring/automation-templates'
import type { ExternalAutomationScope } from '../external/external-automation-scope-client'
import { AutomationListLocalRow } from './AutomationListLocalRow'
import { AutomationListExternalRow } from './AutomationListExternalRow'
import {
  AutomationHostFilterNotice,
  AutomationHostLoadSummary
} from '../hosts/AutomationHostFilterNotice'
import { AutomationListEmptyView } from './AutomationListEmptyView'
import {
  offersAutomationTemplates,
  resolveAutomationListEmptyState
} from './automation-list-empty-state'
import {
  useAutomationSearchSelection,
  type AutomationListSearchCounts
} from './use-automation-list-search'
import { automationHostFilterMenu } from '../hosts/automation-host-filter-entries'
import type { AutomationHostCatalogView } from '../hosts/use-automation-host-catalog'
import type { AutomationHostRecoveryAction } from '../hosts/automation-host-status-descriptors'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { useAutomationListFocusRecovery } from './use-automation-list-focus-recovery'
import { useTranslate } from '@/i18n/use-translate'
import { AutomationTemplateEmptyState } from '../authoring/AutomationTemplateEmptyState'
import { AutomationListTableHeader } from './AutomationListTableHeader'
import { AutomationListToolbar } from './AutomationListToolbar'
import { AutomationListGroupSection } from './AutomationListGroupSection'
import { useAutomationListGroups } from './use-automation-list-groups'
import { useAutomationListSelection } from './use-automation-list-selection'
import { LIST_TABLE_SCROLL_EDGE_SENTINEL_CLASS } from '@/lib/list-interaction/list-table-layout'
import { useScrolledUnder } from '@/lib/list-interaction/use-scrolled-under'
import { AUTOMATIONS_FLUSH_TABS_CLASS } from '../use-automations-list-chrome'

const EMPTY_AUTOMATION_RUNS: ReadonlyMap<string, AutomationRun> = new Map()
type AutomationsListPanelProps = {
  tabs: React.ReactNode
  notice: React.ReactNode
  hasListItems: boolean
  hasFilteredListItems: boolean
  listSearchQuery: string
  isListSearchQueryTooLarge: boolean
  onListSearchQueryChange: (query: string) => void
  listFilter: AutomationListFilter
  onListFilterChange: (filter: AutomationListFilter) => void
  searchCounts: AutomationListSearchCounts
  hostCatalog: AutomationHostCatalogView
  /** "Couldn't check {{host}}", below the host notices; given the toolbar as its focus fallback. */
  uncheckedHostsLine: (focusFallbackRef: React.RefObject<HTMLElement | null>) => React.ReactNode
  onSelectHost: (filter: AutomationHostFilter) => void
  onRecoverHost: (
    action: AutomationHostRecoveryAction,
    entry?: AutomationHostCatalogEntry | null
  ) => void
  /** Both collections as one list in render order; the sort spans local and external rows. */
  sortedListItems: readonly AutomationListViewItem[]
  listSort: AutomationListSort | null
  onListSortChange: (field: AutomationListSortField) => void
  selectedRowKey: string | null
  selectedExternalKey: string | null
  relativeNow: number
  repoMap: ReadonlyMap<string, Repo>
  worktreeMap: ReadonlyMap<string, Worktree>
  repoForRow?: (row: AutomationListRow) => Repo | undefined
  worktreeForRow?: (row: AutomationListRow, repo: Repo | undefined) => Worktree | undefined
  projectHostSetups: readonly ProjectHostSetup[]
  sshConnectionStates: ReadonlyMap<string, Pick<SshConnectionState, 'status'>>
  sshStateByEnvironment?: ReadonlyMap<string, RuntimeEnvironmentSshBucket>
  runtimeStatusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  hostTargetFor: (row: AutomationListRow) => AutomationHostTarget | null
  hostLabelById?: ReadonlyMap<string, string>
  isActionEnabled: (row: AutomationListRow, action: AutomationRowAction) => boolean
  needsMigration?: (row: AutomationListRow) => boolean
  externalActionKey: string | null
  selectAutomationRow: (rowKey: string | null) => void
  selectExternalKey: (externalKey: string | null) => void
  setActivePaneTab: (tab: AutomationPaneTab) => void
  runNow: (row: AutomationListRow) => void
  openEditDialog: (row: AutomationListRow) => void
  toggleAutomation: (row: AutomationListRow) => void
  setAutomationsEnabled: (rows: readonly AutomationListRow[], enabled: boolean) => void
  deleteAutomations: (rows: readonly AutomationListRow[]) => void
  reviewSkippedSetup?: (row: AutomationListRow, content: SetupTrustMismatch) => void
  requestDeleteAutomation: (row: AutomationListRow) => void
  requestExternalAction: (
    manager: ExternalAutomationManager,
    job: ExternalAutomationJob,
    action: ExternalAutomationAction,
    scope: ExternalAutomationScope
  ) => void
  openCreateDialog: (template?: AutomationTemplate) => void
  onOpenDetail: () => void
}

export function AutomationsListPanel(props: AutomationsListPanelProps): React.JSX.Element {
  const t = useTranslate()
  const {
    tabs,
    notice,
    hasListItems,
    hasFilteredListItems,
    listSearchQuery,
    isListSearchQueryTooLarge,
    onListSearchQueryChange,
    listFilter,
    onListFilterChange,
    searchCounts,
    hostCatalog,
    uncheckedHostsLine,
    onSelectHost,
    onRecoverHost,
    sortedListItems,
    listSort,
    onListSortChange,
    selectedRowKey,
    selectedExternalKey,
    relativeNow,
    repoMap,
    repoForRow,
    sshConnectionStates,
    hostLabelById,
    needsMigration,
    externalActionKey,
    selectAutomationRow,
    selectExternalKey,
    setActivePaneTab,
    openCreateDialog,
    onOpenDetail
  } = props
  const listRef = useRef<HTMLDivElement>(null)
  // Use the Filters toolbar as focus fallback now that it owns host controls.
  const toolbarRef = useRef<HTMLDivElement>(null)
  const pendingKeyboardScrollRef = useRef(false)
  const [sentinel, scrolledUnder] = useScrolledUnder()
  const { groups, showHost, orderedItems } = useAutomationListGroups({
    sortedListItems,
    needsMigration,
    repoForRow,
    repoMap,
    hostLabelById
  })
  const rowKeys = React.useMemo(() => orderedItems.map((item) => item.id), [orderedItems])
  const selection = useAutomationListSelection(orderedItems, listRef, props.isActionEnabled)
  const visibleItems = React.useMemo(
    () => orderedItems.map((item) => ({ kind: item.kind, id: item.id })),
    [orderedItems]
  )
  const requestSelectionScroll = React.useCallback(() => {
    pendingKeyboardScrollRef.current = true
  }, [])
  useAutomationSearchSelection({
    searchActive: searchCounts.searchActive,
    visibleItems,
    selectedRowKey,
    selectedExternalKey,
    selectAutomationRow,
    selectExternalKey,
    onAutoSelect: requestSelectionScroll
  })
  useAutomationListFocusRecovery({
    rowKeys,
    containerRef: listRef,
    fallbackRef: toolbarRef
  })
  const handleSearchArrowNavigate = React.useCallback(
    (key: AutomationListArrowKey) => {
      const next = getAutomationListArrowNavigationTarget({
        items: visibleItems,
        selectedId: selectedRowKey,
        selectedExternalKey,
        key
      })
      if (!next) {
        return
      }
      const alreadySelected =
        next.kind === 'local'
          ? selectedExternalKey === null && selectedRowKey === next.id
          : selectedExternalKey === next.id
      if (alreadySelected) {
        listRef.current
          ?.querySelector('[data-current="true"]')
          ?.scrollIntoView({ block: 'nearest' })
        return
      }
      pendingKeyboardScrollRef.current = true
      if (next.kind === 'local') {
        selectExternalKey(null)
        selectAutomationRow(next.id)
      } else {
        selectAutomationRow(null)
        selectExternalKey(next.id)
        setActivePaneTab('overview')
      }
    },
    [
      selectAutomationRow,
      selectExternalKey,
      selectedExternalKey,
      selectedRowKey,
      setActivePaneTab,
      visibleItems
    ]
  )
  const handleSearchEnter = createAutomationListEnterHandler({
    items: visibleItems,
    selectedId: selectedRowKey,
    selectedExternalKey,
    selectAutomationRow,
    selectExternalKey,
    setActivePaneTab,
    onOpenDetail
  })
  React.useEffect(() => {
    if (!pendingKeyboardScrollRef.current) {
      return
    }
    // Why: a selection cleared before search picks the next one has no row yet; keep the request for it.
    const current = listRef.current?.querySelector('[data-current="true"]')
    if (!current) {
      return
    }
    pendingKeyboardScrollRef.current = false
    current.scrollIntoView({ block: 'nearest' })
  }, [selectedExternalKey, selectedRowKey])
  const listFilterActive = isAutomationListFilterActive(listFilter)
  // A leftover single-host query scope from before hosts moved into the Filters menu.
  const legacyScopeStableKey = automationHostFilterStableKey(hostCatalog.resolution.effective)
  const { entries: hostEntries, hostKeysWithRows } = hostCatalog
  const hostFilterMenu = React.useMemo(
    () =>
      automationHostFilterMenu({
        entries: hostEntries,
        hostKeysWithRows,
        selectedKeys: listFilter.hostStableKeys,
        legacyScopeKey: legacyScopeStableKey,
        t
      }),
    [hostEntries, hostKeysWithRows, listFilter.hostStableKeys, legacyScopeStableKey, t]
  )
  const showFilterPills = listFilterActive || legacyScopeStableKey !== null
  const emptyStateInput = {
    resolution: hostCatalog.resolution,
    ...searchCounts,
    filterActive: listFilterActive
  }
  const emptyState = resolveAutomationListEmptyState(emptyStateInput, t)
  const selectLocalRow = React.useCallback(
    (rowKey: string) => {
      selectExternalKey(null)
      selectAutomationRow(rowKey)
      onOpenDetail()
    },
    [onOpenDetail, selectAutomationRow, selectExternalKey]
  )
  const selectExternalRow = React.useCallback(
    (entryKey: string) => {
      selectAutomationRow(null)
      selectExternalKey(entryKey)
      setActivePaneTab('overview')
      onOpenDetail()
    },
    [onOpenDetail, selectAutomationRow, selectExternalKey, setActivePaneTab]
  )
  const rowProps = {
    capturedOwners: hostCatalog.rows.capturedOwners,
    lastRunByAutomationId: EMPTY_AUTOMATION_RUNS,
    relativeNow,
    repoMap,
    worktreeMap: props.worktreeMap,
    repoForRow,
    worktreeForRow: props.worktreeForRow,
    projectHostSetups: props.projectHostSetups,
    sshConnectionStates,
    sshStateByEnvironment: props.sshStateByEnvironment,
    runtimeStatusByEnvironmentId: props.runtimeStatusByEnvironmentId,
    hostTargetFor: props.hostTargetFor,
    hostLabelById,
    isActionEnabled: props.isActionEnabled,
    needsMigration,
    showHost,
    onSelect: selectLocalRow,
    onRunNow: props.runNow,
    onEdit: props.openEditDialog,
    onToggle: props.toggleAutomation,
    onSetEnabled: props.setAutomationsEnabled,
    onDeleteBatch: props.deleteAutomations,
    stillOffered: selection.stillOffered,
    onSelectionGesture: selection.updateSelectionForGesture,
    onOpenMenu: selection.openMenu,
    onMenuOpenChange: selection.onMenuOpenChange,
    onClearSelection: selection.clearSelection,
    onDelete: props.requestDeleteAutomation,
    onReviewSetup: props.reviewSkippedSetup
  }

  return (
    <>
      <RailPageToolbar
        start={tabs}
        className={AUTOMATIONS_FLUSH_TABS_CLASS}
        endRef={toolbarRef}
        end={
          // The search's Enter and arrows follow the opened row, so its highlight comes back.
          <div className="contents" onFocus={() => selection.clearSelection()}>
            <AutomationListToolbar
              listSearchQuery={listSearchQuery}
              isListSearchQueryTooLarge={isListSearchQueryTooLarge}
              onListSearchQueryChange={onListSearchQueryChange}
              onSearchArrowNavigate={handleSearchArrowNavigate}
              onSearchEnter={handleSearchEnter}
              listFilter={listFilter}
              onListFilterChange={onListFilterChange}
              hostEntries={hostFilterMenu.hosts}
              legacyHostScopeKey={legacyScopeStableKey}
            />
          </div>
        }
      />
      <div className={RAIL_PAGE_GUTTER_X}>
        <CollapsePresence value={notice || null}>{(shown) => shown}</CollapsePresence>
        <CollapsePresence value={showFilterPills ? listFilter : null}>
          {(shownFilter) => (
            <div className="flex flex-wrap items-center gap-1.5 py-2">
              <AutomationListFilterPills
                filter={shownFilter}
                onChange={onListFilterChange}
                hostEntries={hostFilterMenu.hosts}
                legacyHostScopeKey={legacyScopeStableKey}
                hostLabel={hostFilterMenu.selectedLabel}
                onClearHost={() => {
                  onListFilterChange({ ...listFilter, hostStableKeys: [] })
                  onSelectHost({ kind: 'all' })
                }}
              />
            </div>
          )}
        </CollapsePresence>
        <AutomationHostFilterNotice
          resolution={hostCatalog.resolution}
          onRecover={(action) => onRecoverHost(action)}
          className="mb-2"
        />
        <AutomationHostLoadSummary {...hostCatalog.loadCounts} />
        {uncheckedHostsLine(toolbarRef)}
      </div>
      <RailPageBody>
        <RailPageScroll
          ref={listRef}
          data-contextual-tour-target="automations-list"
          className="scrollbar-sleek min-h-0 flex-1 overflow-auto"
        >
          <div ref={sentinel} aria-hidden className={LIST_TABLE_SCROLL_EDGE_SENTINEL_CLASS} />
          {hasFilteredListItems ? (
            <div className="min-w-full w-fit">
              <AutomationListTableHeader
                sort={listSort}
                onSort={onListSortChange}
                showHost={showHost}
                scrolledUnder={scrolledUnder}
              />
              {groups.map((group, groupIndex) => (
                <AutomationListGroupSection
                  key={group.id}
                  group={group}
                  isFirst={groupIndex === 0}
                  renderItem={(item) =>
                    item.kind === 'local' ? (
                      <AutomationListLocalRow
                        key={item.id}
                        {...rowProps}
                        row={item.row}
                        isSelected={
                          selection.selectedKeys.size > 0
                            ? selection.selectedKeys.has(item.row.key)
                            : selectedExternalKey === null && selectedRowKey === item.row.key
                        }
                        inBatch={
                          selection.selectedKeys.size > 1 &&
                          selection.selectedKeys.has(item.row.key)
                        }
                        batchRows={selection.menuRowsFor(item.row)}
                      />
                    ) : (
                      <AutomationListExternalRow
                        key={item.id}
                        entry={item.entry}
                        showHost={showHost}
                        isSelected={
                          selection.selectedKeys.size === 0 &&
                          selectedExternalKey === item.entry.key
                        }
                        relativeNow={relativeNow}
                        sshConnectionStates={sshConnectionStates}
                        externalActionKey={externalActionKey}
                        onSelect={selectExternalRow}
                        onRequestAction={props.requestExternalAction}
                      />
                    )
                  }
                />
              ))}
            </div>
          ) : (
            <AutomationListEmptyView
              {...emptyStateInput}
              onRecover={(action) => onRecoverHost(action)}
            />
          )}

          {offersAutomationTemplates(emptyState, hasListItems) ? (
            <AutomationTemplateEmptyState onOpenCreate={openCreateDialog} />
          ) : null}
        </RailPageScroll>
      </RailPageBody>
    </>
  )
}
