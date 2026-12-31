import { useMemo } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import {
  buildProjectFilterIndex,
  projectFilterRepos
} from '@/lib/workspace/sidebar-visibility/project-filter-index'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { getProjectHostSetupProjectionFromState } from './project-host-setup-selector'

export function useSidebarProjectGrouping(enabled = true) {
  const projection = useAppStoreFieldsWhen(
    enabled,
    ['repos', 'projects', 'projectHostSetups'],
    getProjectHostSetupProjectionFromState,
    null
  )
  const groupingSettings = useAppStoreKeyWhen(
    enabled,
    'settings',
    getProjectGroupingSettings,
    undefined
  )
  return useMemo(
    () => ({
      projects: projection?.projects ?? [],
      projectHostSetups: projection?.setups ?? [],
      groupingSettings
    }),
    [projection, groupingSettings]
  )
}

const EMPTY_REPOS: readonly Repo[] = []

export function useProjectFilterIndex(includeHidden = false, enabled = true) {
  const repos = useAppStoreKeyWhen(enabled, 'repos', (value) => value, null)
  const grouping = useSidebarProjectGrouping(enabled)
  const eligible = projectFilterRepos(repos ?? EMPTY_REPOS, includeHidden)
  return useMemo(() => buildProjectFilterIndex(eligible, grouping), [eligible, grouping])
}
