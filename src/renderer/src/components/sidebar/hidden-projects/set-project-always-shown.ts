import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { userManagedRepos } from '../../../../../shared/project/catalog/hidden-projects'

type AlwaysShownTarget = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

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
  const { updateRepo } = useAppStore.getState()
  const results = await Promise.all(
    managed.map((target) =>
      updateRepo(target.id, { alwaysShownAt }, { hostId: getRepoExecutionHostId(target) })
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
