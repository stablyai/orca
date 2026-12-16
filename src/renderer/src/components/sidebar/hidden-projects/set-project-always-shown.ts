import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { AppState } from '@/store/types'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../../shared/sidebar-list/sections/project-grouping-index'
import {
  isRepoHiddenFromProjects,
  userManagedRepos
} from '../../../../../shared/project/catalog/hidden-projects'

type AlwaysShownTarget = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

export type AlwaysShownTargetState = Pick<
  AppState,
  'repos' | 'projects' | 'projectHostSetups' | 'settings'
>

/** Every listed host copy filed under the header's project: any one keeps an emptied header, so state and writes span them all. */
export function getAlwaysShownTargets(
  state: AlwaysShownTargetState,
  headerRepos: readonly Pick<Repo, 'id'>[]
): readonly Repo[] {
  const projection = getProjectHostSetupProjectionFromState(state)
  const projectIndex = buildProjectGroupingIndex({
    projects: projection.projects,
    projectHostSetups: projection.setups,
    groupingSettings: getProjectGroupingSettings(state.settings)
  })
  const repoMap = getIndexedRepoMap(state.repos)
  const keyOf = (repoId: string) => getProjectGroupingForRepo(repoId, repoMap, projectIndex).key
  const keys = new Set(headerRepos.map((repo) => keyOf(repo.id)))
  return userManagedRepos(
    state.repos.filter((repo) => keys.has(keyOf(repo.id)) && !isRepoHiddenFromProjects(repo))
  )
}

/** Keeps (or stops keeping) a project's header listed when workspace filters empty it; a header spanning hosts passes every copy. */
export async function setProjectAlwaysShown(
  targets: readonly AlwaysShownTarget[],
  alwaysShown: boolean,
  name: string
): Promise<boolean> {
  // A shared agent's host's projects are its owner's to configure.
  const managed = userManagedRepos(targets)
  if (managed.length === 0) {
    return true
  }
  const alwaysShownAt = alwaysShown ? Date.now() : null
  const results = await Promise.all(
    managed.map((target) =>
      appStoreActions.updateRepo(
        target.id,
        { alwaysShownAt },
        { hostId: getRepoExecutionHostId(target) }
      )
    )
  )
  const ok = results.every(Boolean)
  if (!ok) {
    toast.error(
      translate(
        'sidebar.alwaysShownProjects.updateFailed',
        "Couldn't update {{name}}. Its host may need an Orca update.",
        { name }
      )
    )
  }
  return ok
}
