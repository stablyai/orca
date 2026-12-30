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
import { useReposInSpace } from '@/lib/spaces/space-scope'
import { SidebarProjectFilterPanel } from './SidebarProjectFilterPanel'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../../../../../shared/repository/appearance/repo-display-labels'
import { withoutHiddenRepos } from '../../../../../../shared/project/catalog/hidden-projects'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

function getProjectFilterVisibilityLabel(
  {
    selectedCount,
    selectedRepos,
    repoLabels
  }: {
    selectedCount: number
    selectedRepos: readonly Repo[]
    repoLabels: ReadonlyMap<string, string>
  },
  t: Translate = translate
): string {
  if (selectedCount === 0) {
    return t('auto.components.sidebar.SidebarRepositoryFilterSection.allProjects', 'All projects')
  }
  if (selectedCount === 1 && selectedRepos[0]) {
    return repoLabels.get(getRepoDisplayLabelKey(selectedRepos[0])) ?? selectedRepos[0].displayName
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
  const managedRepos = useUserManagedRepos()
  const reposInSpace = useReposInSpace(managedRepos)
  // Agents lists every Space.
  const allRepos = setFilterRepoIdsProp ? managedRepos : reposInSpace
  const repos = useMemo(
    () => (includeHidden ? allRepos : withoutHiddenRepos(allRepos)),
    [allRepos, includeHidden]
  )
  const filterRepoIds = filterRepoIdsProp ?? workspaceFilterRepoIds
  const setFilterRepoIds = setFilterRepoIdsProp ?? setWorkspaceFilterRepoIds

  const canFilterRepos = repos.length > 1
  // Ignore removed repo IDs so counts cannot imply a stale active filter.
  const selectedRepoIdSet = useMemo(() => {
    if (filterRepoIds.length === 0) {
      return EMPTY_STRING_SET
    }
    const set = new Set<string>()
    for (const repo of repos) {
      if (filterRepoIds.includes(repo.id)) {
        set.add(repo.id)
      }
    }
    return set
  }, [repos, filterRepoIds])
  const selectedCount = selectedRepoIdSet.size
  const hasRepoFilter = selectedCount > 0
  const selectedRepos = useMemo(
    () => repos.filter((repo) => selectedRepoIdSet.has(repo.id)),
    [repos, selectedRepoIdSet]
  )
  const availableRepos = useMemo(
    () => repos.filter((repo) => !selectedRepoIdSet.has(repo.id)),
    [repos, selectedRepoIdSet]
  )
  // Label over every listed project, so a pill keeps its name once its twin is selected too.
  const repoLabels = useMemo(() => getRepoDisplayLabelsByPath(repos), [repos])
  const visibilityLabel = getProjectFilterVisibilityLabel(
    { selectedCount, selectedRepos, repoLabels },
    t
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
          availableRepos={availableRepos}
          selectedRepos={selectedRepos}
          repoLabels={repoLabels}
          hasRepoFilter={hasRepoFilter}
          filterRepoIds={filterRepoIds}
          setFilterRepoIds={setFilterRepoIds}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
})

export default SidebarRepositoryFilterSection
