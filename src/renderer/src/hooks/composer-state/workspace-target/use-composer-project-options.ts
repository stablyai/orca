import { useMemo } from 'react'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import {
  buildNewWorkspaceCreateTargetOptions,
  getProjectRowHostSetups,
  type BuildNewWorkspaceCreateTargetOptionsInput,
  type NewWorkspaceProjectOption
} from '@/lib/workspace/creation/new-workspace-project-options'
import {
  buildProjectHostSetupOptions,
  type ProjectHostSetupOption
} from '@/lib/workspace/creation/project-host-setup-options'
import { pickerRepos } from '../../../../../shared/project/catalog/hidden-projects'
import {
  getProjectGroupingSettings,
  type ProjectGroupingClientSettings
} from '../../../../../shared/project/grouping/project-grouping-settings'

/** The composer's project picker, grouped with the viewer's own project grouping settings. */
export function useComposerProjectOptions(
  input: Omit<BuildNewWorkspaceCreateTargetOptionsInput, 'groupingSettings'> & {
    settings: ProjectGroupingClientSettings | null | undefined
  }
) {
  const { projects, projectHostSetups, eligibleRepos, projectGroups, hosts } = input
  const groupingSettings = getProjectGroupingSettings(input.settings)
  return useMemo(() => {
    const build = (repos: typeof eligibleRepos): NewWorkspaceProjectOption[] =>
      buildNewWorkspaceCreateTargetOptions({
        projects,
        projectHostSetups,
        eligibleRepos: repos,
        projectGroups,
        hosts,
        groupingSettings
      })
    const listedRepos = pickerRepos(eligibleRepos)
    const listed = build(listedRepos)
    // Only an explicit selection can bring a hidden project back into its picker.
    const forSelection = (id: string | undefined): NewWorkspaceProjectOption[] => {
      const repos =
        id && listedRepos !== eligibleRepos ? pickerRepos(eligibleRepos, id) : listedRepos
      return repos.length === listedRepos.length ? listed : build(repos)
    }
    // Hiding one copy must not let its setup win through a visible copy with the same repo id.
    const owners = new Set(listedRepos.map(getRepoHostIdentity))
    const listedSetups = projectHostSetups.filter((setup) =>
      owners.has(getRepoHostIdentityForParts(setup.repoId, setup.hostId))
    )
    const projectRows = {
      eligibleRepos: listedRepos,
      projectHostSetups: getProjectRowHostSetups(listed, listedSetups)
    }
    return { projectRows, listed, forSelection }
  }, [eligibleRepos, groupingSettings, hosts, projectGroups, projectHostSetups, projects])
}

/** The composer's Run on rows, keeping one row per combined checkout on a host. */
export function useComposerProjectHostSetupOptions(
  input: Omit<Parameters<typeof buildProjectHostSetupOptions>[0], 'groupingSettings'> & {
    settings: ProjectGroupingClientSettings | null | undefined
  }
): ProjectHostSetupOption[] {
  const { projectId, projectHostSetups, eligibleRepos, hosts, selectedSetup } = input
  const groupingSettings = getProjectGroupingSettings(input.settings)
  return useMemo(
    () =>
      buildProjectHostSetupOptions({
        projectId,
        projectHostSetups,
        eligibleRepos,
        hosts,
        selectedSetup,
        groupingSettings
      }),
    [eligibleRepos, groupingSettings, hosts, projectHostSetups, projectId, selectedSetup]
  )
}
