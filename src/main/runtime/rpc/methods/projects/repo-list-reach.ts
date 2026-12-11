import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'

type ListedRepo = { id: string; connectionId?: string | null; executionHostId?: string | null }

/** repo.list's repos and icon ids for its caller: a workspace teammate's own set, or a
 *  project-scoped pairing's shared local projects. The rest stay unnamed. */
export function reposInCallerReach<R extends ListedRepo>(
  repos: readonly R[],
  iconIds: Record<string, string>,
  listed: ReadonlySet<string> | undefined,
  shared: readonly string[] | undefined
): { repos: R[]; iconIds: Record<string, string> } {
  const reached = repos
    .filter((repo) => !listed || listed.has(repo.id))
    .filter(
      (repo) => !shared || (shared.includes(repo.id) && getRepoExecutionHostId(repo) === 'local')
    )
  if (!listed && !shared) {
    return { repos: reached, iconIds }
  }
  const kept = new Set(reached.map((repo) => repo.id))
  return {
    repos: reached,
    iconIds: Object.fromEntries(Object.entries(iconIds).filter(([repoId]) => kept.has(repoId)))
  }
}
