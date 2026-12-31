import { realpath } from 'node:fs/promises'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { isWorktreePathDescendant } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

/** Git lists one repository's worktrees, so the nested-worktree guard misses Orca's other projects. */
export async function assertNoOtherProjectInsideWorktree(
  store: Pick<RuntimeStore, 'getRepos' | 'getAllWorktreeMetaForHost' | 'getFolderWorkspaces'>,
  repoId: string,
  worktreePath: string
): Promise<void> {
  const known = store
    .getFolderWorkspaces()
    .filter(isRepoOnCatalogHost)
    .map(({ folderPath, name }) => ({ path: folderPath, name }))
  for (const repo of store.getRepos()) {
    if (repo.id !== repoId && isRepoOnCatalogHost(repo)) {
      const ids = Object.keys(store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID, repo.id))
      const paths = ids.flatMap((id) => splitWorktreeIdForFilesystem(id)?.worktreePath ?? [])
      known.push(...[repo.path, ...paths].map((path) => ({ path, name: repo.displayName })))
    }
  }
  for (const { path, name } of known) {
    // Only paths spelled inside the worktree reach the disk, so no other drive or WSL distro is woken.
    if (!isWorktreePathDescendant(path.toLowerCase(), worktreePath.toLowerCase())) {
      continue
    }
    // A folder that is gone, or a link that leads outside, loses nothing.
    const real = await Promise.all([realpath(path), realpath(worktreePath)]).catch(
      (error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw new Error(
          `Refusing to delete worktree because Orca could not check another project or workspace in it: "${name}" at ${path} (${errnoCodeOrUnknown(error)}). Restore access to that folder, then retry.`
        )
      }
    )
    if (real && isWorktreePathDescendant(...real)) {
      throw new Error(
        `Refusing to delete worktree because another Orca project or workspace is inside it: "${name}" at ${path}. Move that folder to keep its files. If they can go too, delete it or remove it from Orca first.`
      )
    }
  }
}
