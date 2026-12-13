import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { hasConfirmedNoGitCheckoutAtRoot } from '../../git/repositories/discovery/git-checkout-absence'
import { runAsWslUserAct, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { runWorktreeChangeInvalidators } from '../../ipc/worktrees/listing/worktree-change-invalidators'

export async function reopenProjectAsFolder(
  store: Pick<Store, 'getRepo' | 'getRepos' | 'updateRepo'>,
  repo: Repo
): Promise<Repo> {
  if (isFolderRepo(repo) || getRepoRoutingConnectionId(repo)) {
    return repo
  }
  const { id, path } = repo
  const hostId = getRepoExecutionHostId(repo)
  const gitAbsent = await runAsWslUserAct(wslDistroForPath(path), () =>
    hasConfirmedNoGitCheckoutAtRoot(path)
  )
  const current = store
    .getRepos()
    .find((entry) => entry.id === id && getRepoExecutionHostId(entry) === hostId)
  if (!current || current.path !== path) {
    throw new Error('The project changed while opening the folder. Open it again.')
  }
  if (!gitAbsent || isFolderRepo(current)) {
    return current
  }

  assertWslMoveRepoWritable(store, current)
  const updated = store.updateRepo(current, { kind: 'folder' })
  if (!updated) {
    throw new Error('The project changed while opening the folder. Open it again.')
  }
  runWorktreeChangeInvalidators(id)
  return updated
}
