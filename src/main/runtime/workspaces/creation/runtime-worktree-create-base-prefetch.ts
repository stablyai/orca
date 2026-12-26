import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'

/** Fetches the base a client's open composer would create from, and readies a checkout for it. */
export async function prefetchRuntimeWorktreeCreateBase(args: {
  repoSelector: string
  baseBranch?: string
  store: RuntimeStore | null
  resolveRepo: (selector: string) => Promise<Repo>
  remoteFetches: RuntimeRemoteFetchController
}): Promise<void> {
  const { store } = args
  if (!store) {
    throw new Error('runtime_unavailable')
  }

  const repo = await args.resolveRepo(args.repoSelector)
  const [
    { prefetchWorktreeCreateBase },
    { prepareWorktreeCreateForRepo },
    { getWorktreeCreatePrefetchGitOptions }
  ] = await Promise.all([
    import('../../../workspaces/creation/worktree-create-base-prefetch'),
    import('../../../workspaces/creation/preparation/worktree-create-preparation'),
    import('../../../workspaces/execution-host/project-runtime-git-options')
  ])
  const gitOptions = getWorktreeCreatePrefetchGitOptions(store, repo)
  // Speculative: a client's composer opening is no act on the repo's WSL distro.
  if (await blockedWslDistroForPath(repo.path, gitOptions.wslDistro)) {
    return
  }
  await prefetchWorktreeCreateBase({
    repo,
    baseBranch: args.baseBranch,
    runtime: args.remoteFetches,
    gitOptions,
    prepareCheckout: (base, beforeMaterialization) =>
      prepareWorktreeCreateForRepo(store, repo, base, beforeMaterialization)
  })
}
