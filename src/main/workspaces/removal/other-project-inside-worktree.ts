import { realpath } from 'node:fs/promises'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { NESTED_WORKTREE_REMOVAL_PREFIX } from '#shared/worktree/removal/nested-removal'
import { isWorktreePathDescendant } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

type OtherProjectStore = Pick<
  RuntimeStore,
  'getRepos' | 'getAllWorktreeMetaForHost' | 'getFolderWorkspaces'
>

/** Paths of Orca's other projects that are spelled inside the worktree. */
export async function listOtherProjectsInsideWorktree(
  store: OtherProjectStore,
  repoId: string | undefined,
  worktreePath: string
): Promise<string[]> {
  const known = store
    .getFolderWorkspaces()
    .filter(isRepoOnCatalogHost)
    .map(({ folderPath }) => folderPath)
  for (const repo of store.getRepos()) {
    if (repo.id !== repoId && isRepoOnCatalogHost(repo)) {
      const ids = Object.keys(store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID, repo.id))
      const paths = ids.flatMap((id) => splitWorktreeIdForFilesystem(id)?.worktreePath ?? [])
      known.push(repo.path, ...paths)
    }
  }
  const realWorktreePath = await realpath(worktreePath).catch(() => worktreePath)
  const roots = new Set([worktreePath.toLowerCase(), realWorktreePath.toLowerCase()])
  // Only paths spelled inside the worktree reach the disk, so no other drive or WSL distro is woken.
  return known.filter((path) =>
    [...roots].some((root) => isWorktreePathDescendant(path.toLowerCase(), root))
  )
}

/** Git lists one repository's worktrees, so the nested-worktree guard misses Orca's other projects. */
export async function assertNoOtherProjectInsideWorktree(
  store: OtherProjectStore,
  repoId: string,
  worktreePath: string
): Promise<void> {
  for (const path of await listOtherProjectsInsideWorktree(store, repoId, worktreePath)) {
    const refusal = `${NESTED_WORKTREE_REMOVAL_PREFIX} ${path}`
    // A folder that is gone, or a link that leads outside, loses nothing.
    const real = await Promise.all([realpath(path), realpath(worktreePath)]).catch(
      (error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw new Error(refusal, { cause: error })
      }
    )
    if (real && isWorktreePathDescendant(...real)) {
      throw new Error(refusal)
    }
  }
}
