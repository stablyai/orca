import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'

// Two hosts can list one repo.id. The phone keys caches, selections and routes by id, so a later
// host's copy gets its own id here, and calls put the host's id back.
const SEPARATOR = '\u0001'

type ListedRepo = { id: string; executionHostId?: ExecutionHostId | null }

/** The id the owning host knows this repo by. */
export function hostRepoId(repoId: string): string {
  const end = repoId.indexOf(SEPARATOR)
  return end === -1 ? repoId : repoId.slice(0, end)
}

export function aliasTwinRepos<T extends ListedRepo>(
  desktopRepos: readonly T[],
  serverRepos: readonly T[]
): T[] {
  const taken = new Set(desktopRepos.map((repo) => repo.id))
  return serverRepos.map((repo) => {
    if (!taken.has(repo.id)) {
      taken.add(repo.id)
      return repo
    }
    return { ...repo, id: `${repo.id}${SEPARATOR}${getRepoExecutionHostId(repo)}` }
  })
}

/** `params` as the host reads them: every aliased id, wherever it sits, back to the host's own. */
export function withHostRepoIds(params: unknown): unknown {
  if (typeof params === 'string') {
    const start = params.indexOf(SEPARATOR)
    return start === -1 ? params : params.slice(0, start)
  }
  if (Array.isArray(params)) {
    return params.map(withHostRepoIds)
  }
  if (typeof params !== 'object' || params === null) {
    return params
  }
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [hostRepoId(key), withHostRepoIds(value)])
  )
}
