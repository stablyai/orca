import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export function readResolvedWorktreeRepo(
  store: Pick<RuntimeStore, 'getRepoForHost' | 'getRepoRegistrations'>,
  { repoId, hostId }: Pick<Worktree, 'repoId' | 'hostId'>
) {
  if (hostId) {
    return store.getRepoForHost(repoId, hostId)
  }
  const registrations = store.getRepoRegistrations(repoId)
  return registrations.length === 1
    ? store.getRepoForHost(repoId, getRepoExecutionHostId(registrations[0]))
    : undefined
}
