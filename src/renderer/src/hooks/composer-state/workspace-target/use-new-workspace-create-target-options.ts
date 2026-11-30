import { useMemo } from 'react'
import {
  buildNewWorkspaceCreateTargetOptions,
  type BuildNewWorkspaceCreateTargetOptionsInput,
  type NewWorkspaceProjectOption
} from '@/lib/workspace/creation/new-workspace-project-options'
import { pickerRepos } from '../../../../../shared/project/catalog/hidden-projects'
import {
  getProjectGroupingSettings,
  type ProjectGroupingClientSettings
} from '../../../../../shared/project/grouping/project-grouping-settings'

/** The composer's project picker, grouped with the viewer's own project grouping settings. */
export function useNewWorkspaceCreateTargetOptions(
  input: Omit<BuildNewWorkspaceCreateTargetOptionsInput, 'groupingSettings'> & {
    selectedRepoId: string | undefined
    settings: ProjectGroupingClientSettings | null | undefined
  }
): NewWorkspaceProjectOption[] {
  const { projects, projectHostSetups, eligibleRepos, projectGroups, hosts, selectedRepoId } = input
  const groupingSettings = getProjectGroupingSettings(input.settings)
  return useMemo(
    () =>
      buildNewWorkspaceCreateTargetOptions({
        projects,
        projectHostSetups,
        eligibleRepos: pickerRepos(eligibleRepos, selectedRepoId),
        projectGroups,
        hosts,
        groupingSettings
      }),
    [
      eligibleRepos,
      groupingSettings,
      hosts,
      projectGroups,
      projectHostSetups,
      projects,
      selectedRepoId
    ]
  )
}
