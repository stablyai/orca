import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeQueries } from './runtime-managed-worktree-queries'
import type { ResolvedWorktreeSnapshot } from './runtime-resolved-worktree-cache'
import { runtimeHiddenRepos } from './runtime-visible-catalog'
import { resolveWorktreeHostRouting } from './worktree-launch-host-repo'

/**
 * Match desktop visibility, including imported worktrees, through the worktree.list gate.
 * `includeSidebarHidden` skips the sidebar filter completely; `includeHiddenExternalWorktrees`
 * admits only hidden `external` worktrees (leaving forgotten checkouts, `agent-scratch`, and
 * other hidden rows out). Hidden repos and ambiguous owners stay out in all modes.
 */
export function visibleWorktreeSnapshot(
  store: RuntimeStore | null,
  queries: RuntimeManagedWorktreeQueries,
  snapshot: ResolvedWorktreeSnapshot,
  {
    sourceDefaultsSupported = true,
    includeSidebarHidden = false,
    includeHiddenExternalWorktrees = false
  }: {
    sourceDefaultsSupported?: boolean
    includeSidebarHidden?: boolean
    includeHiddenExternalWorktrees?: boolean
  } = {}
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
      if (!includeHiddenExternalWorktrees) {
        return queries.isVisible(worktree, matcher, sourceDefaultsSupported, settings, repoOwners)
      }
      const visibility = queries.detectVisibility(
        worktree,
        matcher,
        sourceDefaultsSupported,
        settings,
        repoOwners
      )
      return visibility.visible || (!visibility.forgotten && visibility.ownership === 'external')
    })
  }
}
