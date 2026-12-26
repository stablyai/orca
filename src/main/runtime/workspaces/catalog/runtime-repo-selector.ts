import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { storedNameMatcher } from '../../../../shared/text/typed-name-normalization'
import { runtimePathsEqual } from './runtime-worktree-path-identity'

/** Carry optional host through every re-resolution: one repo id can be registered on several hosts. */
export type RuntimeRepoSelector =
  | string
  | { readonly selector: string; readonly hostId: ExecutionHostId }

/** The wire pair (`repo`, optional `repoHostId`) as one selector; absent host keeps the old string. */
export function hostQualifiedRepoSelector(
  selector: string,
  hostId: ExecutionHostId | undefined
): RuntimeRepoSelector {
  return hostId ? { selector, hostId } : selector
}

export function runtimeRepoSelectorText(selector: RuntimeRepoSelector): string {
  return typeof selector === 'string' ? selector : selector.selector
}

export function runtimeRepoSelectorHostId(
  selector: RuntimeRepoSelector
): ExecutionHostId | undefined {
  return typeof selector === 'string' ? undefined : selector.hostId
}

export function filterReposBySelector(repos: readonly Repo[], selector: string): Repo[] {
  if (selector.startsWith('id:')) {
    return repos.filter((repo) => repo.id === selector.slice(3))
  }
  if (selector.startsWith('path:')) {
    return repos.filter((repo) => runtimePathsEqual(repo.path, selector.slice(5)))
  }
  if (selector.startsWith('name:')) {
    const matchesName = storedNameMatcher(selector.slice(5))
    return repos.filter((repo) => matchesName(repo.displayName))
  }
  const matchesName = storedNameMatcher(selector)
  return repos.filter(
    (repo) =>
      repo.id === selector ||
      runtimePathsEqual(repo.path, selector) ||
      matchesName(repo.displayName)
  )
}
