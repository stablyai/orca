import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  isRepoHiddenFromProjects,
  userManagedRepos
} from '../../../../../shared/project/catalog/hidden-projects'

type AlwaysShownTarget = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

/** Every listed host copy behind a header: any one keeps an emptied header, so state and writes must span them all. */
export function getAlwaysShownTargets(
  repos: readonly Repo[],
  headerRepos: readonly Pick<Repo, 'id'>[]
): readonly Repo[] {
  const ids = new Set(headerRepos.map((repo) => repo.id))
  return userManagedRepos(
    repos.filter((repo) => ids.has(repo.id) && !isRepoHiddenFromProjects(repo))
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
