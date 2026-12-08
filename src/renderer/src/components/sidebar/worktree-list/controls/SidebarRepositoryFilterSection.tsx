import React, { useCallback, useMemo } from 'react'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { optionRowClass, OptionRowValue } from './OptionRowValue'
import { SidebarProjectFilterPanel } from './SidebarProjectFilterPanel'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../../../../../shared/repository/appearance/repo-display-labels'
import {
  buildProjectFilterEntries,
  projectFilterEntrySelection,
  type ProjectFilterEntry
} from '../../../../../../shared/sidebar-list/sections/project-filter-entries'
import { withoutHiddenRepos } from '../../../../../../shared/project/catalog/hidden-projects'
import { buildProjectGroupingIndex } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

function getProjectFilterVisibilityLabel(
  {
    selectedCount,
    selectedEntries,
    selectedRepoIds
  }: {
    selectedCount: number
    selectedEntries: readonly ProjectFilterEntry[]
    selectedRepoIds: ReadonlySet<string>
  },
  t: Translate = translate
): string {
  if (selectedCount === 0) {
    return t('auto.components.sidebar.SidebarRepositoryFilterSection.allProjects', 'All projects')
  }
  if (selectedCount === 1 && selectedEntries[0]) {
    const entry = selectedEntries[0]
    const selection = projectFilterEntrySelection(entry, selectedRepoIds)
    return selection.partial
      ? `${entry.label} ${selection.selected}/${entry.repoIds.length}`
      : entry.label
  }
  return t(
    'auto.components.sidebar.SidebarRepositoryFilterSection.selectedProjects',
    '{{count}} projects',
    { count: selectedCount, defaultValue_one: '{{count}} project' }
  )
}

type SidebarRepositoryFilterSectionProps = {
  icon?: React.ReactNode
  preserveWorkspaceBoardOpen?: boolean
  // Agents inject their own persisted filter; workspace navigation supplies the defaults.
  filterRepoIds?: readonly string[]
  setFilterRepoIds?: (ids: string[]) => void
  /** Lists hidden projects too, for views (Agents) that still show their work. */
  includeHidden?: boolean
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

const SidebarRepositoryFilterSection = React.memo(function SidebarRepositoryFilterSection({
  icon,
  preserveWorkspaceBoardOpen = false,
  filterRepoIds: filterRepoIdsProp,
  setFilterRepoIds: setFilterRepoIdsProp,
  includeHidden = false
}: SidebarRepositoryFilterSectionProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const workspaceFilterRepoIds = useAppStoreKey('filterRepoIds')
  const { setFilterRepoIds: setWorkspaceFilterRepoIds } = appStoreActions
  const allRepos = useUserManagedRepos()
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const settings = useAppStore((s) => s.settings)
  const groupingSettings = useMemo(() => getProjectGroupingSettings(settings), [settings])
  const repos = useMemo(
    () => (includeHidden ? allRepos : withoutHiddenRepos(allRepos)),
    [allRepos, includeHidden]
  )
  const filterRepoIds = filterRepoIdsProp ?? workspaceFilterRepoIds
  const setFilterRepoIds = setFilterRepoIdsProp ?? setWorkspaceFilterRepoIds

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
  const repoLabels = useMemo(() => getRepoDisplayLabelsByPath(repos), [repos])
  const entries = useMemo(
    () =>
      buildProjectFilterEntries(repos, projectIndex).map((entry) => ({
        ...entry,
        label: repoLabels.get(getRepoDisplayLabelKey(entry.repo)) ?? entry.label
      })),
    [repos, projectIndex, repoLabels]
  )

  // Ignore removed repo IDs so counts cannot imply a stale active filter.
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
  const selectedEntries = useMemo(
    () =>
      entries.filter((entry) => projectFilterEntrySelection(entry, selectedRepoIdSet).selected > 0),
    [entries, selectedRepoIdSet]
  )
  const selectedCount = selectedEntries.length
  const hasRepoFilter = selectedCount > 0
  // A partial filter arrives from before grouping, or from a host added later; keep it selectable to complete.
  const availableEntries = useMemo(
    () =>
      entries.filter((entry) => {
        const selection = projectFilterEntrySelection(entry, selectedRepoIdSet)
        return selection.selected < entry.repoIds.length
      }),
    [entries, selectedRepoIdSet]
  )
  // Show the controls whenever a filter is active, even for one project: a per-host filter needs clearing.
  const canFilterRepos = entries.length > 1 || hasRepoFilter
  const visibilityLabel = getProjectFilterVisibilityLabel(
    { selectedCount, selectedEntries, selectedRepoIds: selectedRepoIdSet },
    t
  )

  const selectEntry = useCallback(
    (entry: ProjectFilterEntry) => {
      const missing = entry.repoIds.filter((id) => !filterRepoIds.includes(id))
      if (missing.length > 0) {
        setFilterRepoIds([...filterRepoIds, ...missing])
      }
    },
    [filterRepoIds, setFilterRepoIds]
  )

  const removeEntry = useCallback(
    (entry: ProjectFilterEntry) => {
      setFilterRepoIds(filterRepoIds.filter((id) => !entry.repoIds.includes(id)))
    },
    [filterRepoIds, setFilterRepoIds]
  )

  const clearRepos = useCallback(() => setFilterRepoIds([]), [setFilterRepoIds])

  if (!canFilterRepos) {
    return null
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className={optionRowClass(icon, true)}>
          <span>
            {t('auto.components.sidebar.SidebarRepositoryFilterSection.7679f0c268', 'Projects')}
          </span>
          <OptionRowValue truncate>{visibilityLabel}</OptionRowValue>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-64"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <div className="flex items-center justify-between px-2 py-1">
          <span className="text-[11px] font-semibold text-muted-foreground">
            {t('auto.components.sidebar.SidebarRepositoryFilterSection.7679f0c268', 'Projects')}
            {hasRepoFilter && (
              <span className="ml-1.5 font-medium text-foreground">· {selectedCount}</span>
            )}
          </span>
          <button
            type="button"
            onClick={clearRepos}
            className="rounded-full px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent"
            disabled={!hasRepoFilter}
          >
            {t('auto.components.sidebar.SidebarRepositoryFilterSection.d3a9c4cea1', 'Clear')}
          </button>
        </div>

        <SidebarProjectFilterPanel
          availableEntries={availableEntries}
          selectedEntries={selectedEntries}
          selectedRepoIds={selectedRepoIdSet}
          hasRepoFilter={hasRepoFilter}
          onSelectEntry={selectEntry}
          onRemoveEntry={removeEntry}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
})

export default SidebarRepositoryFilterSection
