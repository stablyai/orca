import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import type { Repo } from '../../../shared/repository/repo-types'

/**
 * The project row `repoId` names on `hostId`. Without a host only an id no other host shares
 * resolves: guessing from the focused host could aim a Perforce copy at another machine.
 */
export function findPerforceProjectRow<
  T extends Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>
>(repos: readonly T[], repoId: string, hostId: string | null | undefined): T | null {
  if (hostId) {
    return repos.find((repo) => repoMatchesHostIdentity(repo, repoId, hostId)) ?? null
  }
  const matches = repos.filter((repo) => repo.id === repoId)
  return matches.length === 1 ? matches[0] : null
}
