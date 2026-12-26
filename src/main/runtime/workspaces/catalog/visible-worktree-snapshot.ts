import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeQueries } from './runtime-managed-worktree-queries'
import type { ResolvedWorktreeSnapshot } from './runtime-resolved-worktree-cache'
import { runtimeHiddenRepos } from './runtime-visible-catalog'
import { resolveWorktreeHostRouting } from './worktree-launch-host-repo'

/**
 * Match desktop visibility, including imported worktrees, through the worktree.list gate.
 * `includeSidebarHidden` skips only the sidebar filter; hidden repos and ambiguous owners stay out.
 */
export function visibleWorktreeSnapshot(
  store: RuntimeStore | null,
  queries: RuntimeManagedWorktreeQueries,
  snapshot: ResolvedWorktreeSnapshot,
  { sourceDefaultsSupported = true, includeSidebarHidden = false }
): ResolvedWorktreeSnapshot {
  const settings = store?.getSettings()
  const matchers = includeSidebarHidden
    ? undefined
    : queries.buildVisibilityMatchers(snapshot.worktrees, sourceDefaultsSupported, settings)
  const hiddenRepos = runtimeHiddenRepos(store)
  const repos = store?.getRepos() ?? []
  const repoOwners = createRepoRowExecutionHostLookup(repos)
  return {
    ...snapshot,
    worktrees: snapshot.worktrees.filter((worktree) => {
      const owner = resolveWorktreeHostRouting(repos, worktree, repoOwners)
      if (owner.kind === 'ambiguous' || hiddenRepos.hasWorktree(worktree)) {
        return false
      }
      if (includeSidebarHidden) {
        return true
      }
      const matcher =
        owner.kind === 'resolved'
          ? matchers?.get(getRepoHostIdentityForParts(worktree.repoId, owner.hostId))
          : undefined
      return queries.isVisible(worktree, matcher, sourceDefaultsSupported, settings, repoOwners)
    })
  }
}
