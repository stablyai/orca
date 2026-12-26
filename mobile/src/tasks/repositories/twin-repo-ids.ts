import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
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

/** The server an aliased id names, known even while that server's repos are not listed. */
export function twinRepoServer(repoId: string): ExecutionHostId | undefined {
  const host = parseExecutionHostId(repoId.split(SEPARATOR)[1])
  return host?.kind === 'runtime' ? host.id : undefined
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

/** `params` as the host reads them: repo id params back to the host's own ids, everything else untouched. */
export function withHostRepoIds(params: unknown): unknown {
  return typeof params !== 'object' || params === null || Array.isArray(params)
    ? params
    : Object.fromEntries(
        Object.entries(params).map(([key, value]) => [key, withHostRepoId(key, value)])
      )
}

function withHostRepoId(key: string, value: unknown): unknown {
  switch (key) {
    case 'repo':
    case 'repoId':
      return typeof value === 'string' ? hostRepoId(value) : value
    case 'defaultRepoSelection':
      return Array.isArray(value)
        ? [...new Set(value.map((id) => withHostRepoId('repoId', id)))]
        : value
    // agent.launch carries worktree.create's params as target.create.
    case 'target':
    case 'create':
      return withHostRepoIds(value)
    default:
      return value
  }
}
