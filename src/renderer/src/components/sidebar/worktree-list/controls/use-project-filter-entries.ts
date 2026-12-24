import { useMemo } from 'react'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import {
  buildProjectFilterEntries,
  type ProjectFilterEntry
} from '../../../../../../shared/sidebar-list/sections/project-filter-entries'
import {
  buildProjectGroupingIndex,
  type ProjectSectionRepo
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'

// Why: group by the sidebar's own resolved projection and settings, or the filter splits what it shows joined.
export function useProjectFilterEntries<R extends ProjectSectionRepo>(
  repos: readonly R[]
): ProjectFilterEntry<R>[] {
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const settings = useAppStoreKey('settings')
  const groupingSettings = useMemo(() => getProjectGroupingSettings(settings), [settings])
  const projectIndex = useMemo(
    () =>
      buildProjectGroupingIndex({
        projects: projectHostSetupProjection.projects,
        projectHostSetups: projectHostSetupProjection.setups,
        groupingSettings
      }),
    [projectHostSetupProjection, groupingSettings]
  )
  return useMemo(() => buildProjectFilterEntries(repos, projectIndex), [repos, projectIndex])
}
