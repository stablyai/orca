import React, { useCallback, useMemo, useState } from 'react'
import {
  CalendarClock,
  Check,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  ListFilter,
  Minus,
  Moon,
  Server,
  SquareArrowOutUpRight,
  SquareTerminal
} from 'lucide-react'
import { canHidePoppedOut } from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { FilterToggleRow } from './FilterToggleRow'
import {
  clearSidebarFiltersKeepingActiveRow,
  setShowSleepingWorkspacesKeepingActiveRow
} from './sleeping-workspaces-visibility'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { isUnassignedShortcutLabel } from '@/i18n/unassigned-label'
import { searchProjectEntries } from './project-filter-search'
import {
  buildProjectFilterEntries,
  projectFilterEntrySelection,
  type ProjectFilterEntry
} from '../../../../../../shared/sidebar-list/sections/project-filter-entries'
import { buildProjectGroupingIndex } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useWorkspaceOptionsFilterBadge } from './use-workspace-options-filter-badge'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { withoutHiddenRepos } from '../../../../../../shared/project/catalog/hidden-projects'

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

const isPlainKey = (event: React.KeyboardEvent, key: string): boolean =>
  event.key === key && !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)

const lastSwitchIn = (menu: Element | null): HTMLElement | undefined =>
  Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]') ?? []).at(-1)

type SidebarFilterProps = {
  preserveWorkspaceBoardOpen?: boolean
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left'
  contentSide?: 'top' | 'right' | 'bottom' | 'left'
  onMenuOpenChange?: (open: boolean) => void
}

const SidebarFilter = React.memo(function SidebarFilter({
  preserveWorkspaceBoardOpen = false,
  tooltipSide = 'bottom',
  contentSide = 'right',
  onMenuOpenChange
}: SidebarFilterProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const searchProjectsLabel = t(
    'auto.components.sidebar.SidebarFilter.489d1c8c9f',
    'Search projects...'
  )
  const showSleepingWorkspaces = useAppStoreKey('showSleepingWorkspaces')
  // Expose user bindings here so the filter menu also teaches the sleeping-workspace shortcut.
  const sleepingShortcut = useShortcutLabel('sidebar.sleepingWorkspaces.toggle')
  const hideDefaultBranchWorkspace = useAppStoreKey('hideDefaultBranchWorkspace')
  const hideAutomationGeneratedWorkspaces = useAppStoreKey('hideAutomationGeneratedWorkspaces')
  const hideCliCreatedWorkspaces = useAppStoreKey('hideCliCreatedWorkspaces')
  const hideDetachedHeadWorkspaces = useAppStoreKey('hideDetachedHeadWorkspaces')
  const hidePoppedOutWorkspaces = useAppStoreKey('hidePoppedOutWorkspaces')
  const alwaysShowDefaultBranchWorkspace = useAppStoreKey('alwaysShowDefaultBranchWorkspace')
  const filterRepoIds = useAppStoreKey('filterRepoIds')
  const allRepos = useAppStoreKey('repos')
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const settings = useAppStoreKey('settings')
  const groupingSettings = useMemo(() => getProjectGroupingSettings(settings), [settings])
  const repos = useMemo(() => withoutHiddenRepos(allRepos), [allRepos])
  // Why: group by the sidebar's own resolved projection and settings, or the filter splits what it shows joined.
  const projectIndex = useMemo(
    () =>
      buildProjectGroupingIndex({
        projects: projectHostSetupProjection.projects,
        projectHostSetups: projectHostSetupProjection.setups,
        groupingSettings
      }),
    [projectHostSetupProjection, groupingSettings]
  )
  // Why: the sidebar lists one section per project, so this drawer's filter lists one row per project too.
  const entries = useMemo(
    () => buildProjectFilterEntries(repos, projectIndex),
    [repos, projectIndex]
  )
  const {
    setHideDefaultBranchWorkspace,
    setHideAutomationGeneratedWorkspaces,
    setHideCliCreatedWorkspaces,
    setHideDetachedHeadWorkspaces,
    setHidePoppedOutWorkspaces,
    setAlwaysShowDefaultBranchWorkspace,
    setFilterRepoIds,
    addRepo
  } = appStoreActions
  const showHidePoppedOut = canHidePoppedOut()

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [commandValueOverride, setCommandValueOverride] = useState<string | null>(null)

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next)
      onMenuOpenChange?.(next)
      if (!next) {
        setQuery('')
      }
    },
    [onMenuOpenChange]
  )

  const handleToggleEntry = useCallback(
    (entry: ProjectFilterEntry) => {
      const allSelected = entry.repoIds.every((id) => filterRepoIds.includes(id))
      setFilterRepoIds(
        allSelected
          ? filterRepoIds.filter((id) => !entry.repoIds.includes(id))
          : [...filterRepoIds, ...entry.repoIds.filter((id) => !filterRepoIds.includes(id))]
      )
    },
    [filterRepoIds, setFilterRepoIds]
  )

  // Ignore removed repo IDs so they cannot inflate counts or imply an active filter.
  const selectedRepoIdSet = useMemo(() => {
    if (filterRepoIds.length === 0) {
      return EMPTY_STRING_SET
    }
    const set = new Set<string>()
    for (const entry of entries) {
      for (const id of entry.repoIds) {
        if (filterRepoIds.includes(id)) {
          set.add(id)
        }
      }
    }
    return set
  }, [entries, filterRepoIds])
  const selectedCount = useMemo(
    () =>
      entries.filter((entry) => projectFilterEntrySelection(entry, selectedRepoIdSet).selected > 0)
        .length,
    [entries, selectedRepoIdSet]
  )
  const hasRepoFilter = selectedCount > 0
  // Show the controls whenever a filter is active, even for one project: a per-host filter needs clearing.
  const canFilterRepos = entries.length > 1 || hasRepoFilter
  const { hasAnyFilter, activeFilterCount } = useWorkspaceOptionsFilterBadge()

  const filteredEntries = useMemo(() => searchProjectEntries(entries, query), [entries, query])
  const commandValue =
    commandValueOverride && filteredEntries.some((entry) => entry.key === commandValueOverride)
      ? commandValueOverride
      : (filteredEntries[0]?.key ?? '')
  const allSelected =
    canFilterRepos &&
    entries.every(
      (entry) =>
        projectFilterEntrySelection(entry, selectedRepoIdSet).selected === entry.repoIds.length
    )

  // Use current entries so Select All includes projects added while the popover stays open.
  const selectAllRepos = useCallback(() => {
    setFilterRepoIds(entries.flatMap((entry) => entry.repoIds))
  }, [entries, setFilterRepoIds])

  const clearRepos = useCallback(() => setFilterRepoIds([]), [setFilterRepoIds])

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              type="button"
              aria-label={
                hasAnyFilter
                  ? t(
                      'auto.components.sidebar.SidebarFilter.75405270ed',
                      'Edit filters ({{value0}} active)',
                      { value0: activeFilterCount }
                    )
                  : t('auto.components.sidebar.SidebarFilter.f506a1262a', 'Filter workspaces')
              }
              data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
            >
              <ListFilter className="size-3.5" strokeWidth={2.25} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide} sideOffset={6}>
          {hasAnyFilter
            ? t('auto.components.sidebar.SidebarFilter.ee240a39eb', 'Edit filters')
            : t('auto.components.sidebar.SidebarFilter.f506a1262a', 'Filter workspaces')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side={contentSide}
        align="start"
        sideOffset={8}
        className="w-72"
        onKeyDown={(event) => {
          if (
            isPlainKey(event, 'ArrowDown') &&
            event.target === lastSwitchIn(event.currentTarget)
          ) {
            event.currentTarget.querySelector('input')?.focus()
          }
        }}
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <FilterToggleRow
          icon={<Moon className="size-3.5" />}
          label={t('auto.components.sidebar.SidebarFilter.638a2d221d', 'Hide sleeping')}
          checked={!showSleepingWorkspaces}
          onChange={(hideSleeping) => setShowSleepingWorkspacesKeepingActiveRow(!hideSleeping)}
          shortcutLabel={isUnassignedShortcutLabel(sleepingShortcut) ? undefined : sleepingShortcut}
        />
        {/* Show the exemption only while its parent sleeping-workspace filter can use it. */}
        <Collapse open={!showSleepingWorkspaces}>
          <FilterToggleRow
            indented
            icon={<GitBranch className="size-3.5" />}
            label={t(
              'auto.components.sidebar.SidebarFilter.keepDefaultBranch',
              'Except default branch'
            )}
            ariaLabel={t(
              'auto.components.sidebar.SidebarFilter.keepDefaultBranchAria',
              'Keep the default branch visible while hiding sleeping workspaces'
            )}
            checked={alwaysShowDefaultBranchWorkspace}
            onChange={setAlwaysShowDefaultBranchWorkspace}
          />
        </Collapse>
        <FilterToggleRow
          icon={<GitBranch className="size-3.5" />}
          label={t('auto.components.sidebar.SidebarFilter.e5cb32a898', 'Hide default branch')}
          checked={hideDefaultBranchWorkspace}
          onChange={setHideDefaultBranchWorkspace}
        />
        <FilterToggleRow
          icon={<CalendarClock className="size-3.5" />}
          label={t(
            'auto.components.sidebar.SidebarFilter.automationCreated',
            'Hide automation-created'
          )}
          checked={hideAutomationGeneratedWorkspaces}
          onChange={setHideAutomationGeneratedWorkspaces}
        />
        <FilterToggleRow
          icon={<SquareTerminal className="size-3.5" />}
          label={t('auto.components.sidebar.SidebarFilter.cliCreated', 'Hide CLI-created')}
          checked={hideCliCreatedWorkspaces}
          onChange={setHideCliCreatedWorkspaces}
        />
        <FilterToggleRow
          icon={<GitCommitHorizontal className="size-3.5" />}
          label={t('auto.components.sidebar.SidebarFilter.detachedHead', 'Hide detached HEAD')}
          checked={hideDetachedHeadWorkspaces}
          onChange={setHideDetachedHeadWorkspaces}
        />
        {showHidePoppedOut && (
          <FilterToggleRow
            icon={<SquareArrowOutUpRight className="size-3.5" />}
            label={t(
              'auto.components.sidebar.SidebarWorkspaceFilterSection.poppedOut',
              'Hide popped-out workspaces'
            )}
            checked={hidePoppedOutWorkspaces}
            onChange={setHidePoppedOutWorkspaces}
          />
        )}

        {canFilterRepos && (
          <>
            <DropdownMenuSeparator />
            <div className="flex items-center justify-between px-2 py-1">
              <span className="text-[11px] font-semibold tracking-wide uppercase text-muted-foreground">
                {t('auto.components.sidebar.SidebarFilter.5f7085a077', 'Projects')}
                {hasRepoFilter && (
                  <span className="ml-1.5 normal-case tracking-normal font-medium text-foreground">
                    · {selectedCount}
                  </span>
                )}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={selectAllRepos}
                  className="rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent"
                  disabled={allSelected}
                >
                  {t('auto.components.sidebar.SidebarFilter.139877b384', 'Select all')}
                </button>
                <button
                  type="button"
                  onClick={clearRepos}
                  className="rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent"
                  disabled={!hasRepoFilter}
                >
                  {t('auto.components.sidebar.SidebarFilter.779b7ba05d', 'Clear')}
                </button>
              </div>
            </div>

            <Command
              shouldFilter={false}
              value={commandValue}
              onValueChange={setCommandValueOverride}
              className="bg-transparent"
            >
              <CommandInput
                autoFocus
                placeholder={searchProjectsLabel}
                value={query}
                onValueChange={(nextQuery) => {
                  // Reset keyboard selection when typing produces a new result list.
                  setCommandValueOverride(null)
                  setQuery(nextQuery)
                }}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  // The only keyboard way to the switches above; elsewhere in the text Arrow Up moves the caret.
                  if (isPlainKey(event, 'ArrowUp') && event.currentTarget.selectionEnd === 0) {
                    event.preventDefault()
                    lastSwitchIn(event.currentTarget.closest('[role="menu"]'))?.focus()
                  }
                }}
                className="h-8 py-2 text-xs"
                wrapperClassName="mx-1 rounded-[7px] border border-border/70 px-2"
                iconClassName="h-3.5 w-3.5"
              />
              <CommandList className="max-h-64 py-1">
                <CommandEmpty className="py-4 text-[11px]">
                  {t('auto.components.sidebar.SidebarFilter.b9e8802e73', 'No projects match')}
                </CommandEmpty>
                {filteredEntries.map((entry) => {
                  const selection = projectFilterEntrySelection(entry, selectedRepoIdSet)
                  const checked = selection.selected === entry.repoIds.length
                  return (
                    <CommandItem
                      key={entry.key}
                      value={entry.key}
                      onSelect={() => handleToggleEntry(entry)}
                      className="mx-1 my-0.5 items-center gap-2 rounded-[7px] px-2 py-1 text-[12px] leading-5 font-medium data-[selected=true]:bg-black/8 dark:data-[selected=true]:bg-white/14"
                    >
                      <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                        <RepoBadgeLabel
                          name={entry.label}
                          color={entry.repo.badgeColor}
                          repo={entry.repo}
                          className="max-w-full"
                        />
                        {entry.allRemote && (
                          <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[9px] font-medium leading-none text-muted-foreground">
                            <Server className="size-2.5" />
                            {t('auto.components.sidebar.SidebarFilter.81ded53722', 'SSH')}
                          </span>
                        )}
                      </span>
                      {/* A filter saved per host selects only part of the project's copies. */}
                      {selection.partial && (
                        <span className="shrink-0 text-[9px] leading-none text-muted-foreground">
                          {selection.selected}/{entry.repoIds.length}
                        </span>
                      )}
                      {checked && (
                        <Check className="size-3 shrink-0 text-primary" strokeWidth={3} />
                      )}
                      {selection.partial && (
                        <Minus className="size-3 shrink-0 text-primary" strokeWidth={3} />
                      )}
                    </CommandItem>
                  )
                })}
              </CommandList>
            </Command>
          </>
        )}

        <DropdownMenuSeparator />
        {/* Keep Add project visible even when the project-filter section disappears at zero/one projects. */}
        <div className="flex items-center justify-between gap-1 px-1 py-1">
          {hasAnyFilter ? (
            <button
              type="button"
              onClick={clearSidebarFiltersKeepingActiveRow}
              className="rounded-[5px] px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {t('auto.components.sidebar.SidebarFilter.92a23e6d07', 'Reset filters')}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={() => addRepo()}
            className="inline-flex items-center gap-1.5 rounded-[5px] px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <FolderPlus className="size-3.5" />
            {t('auto.components.sidebar.SidebarFilter.e3b3898218', 'Add project')}
          </button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
})

export default SidebarFilter
