import { getRepoHostIdentity } from '../../../../src/shared/repository/repo-host-identity'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import type { HostWorktreeDisplay } from '../catalog/host-worktree-display'

export function hostCatalogDependencies(
  display: HostWorktreeDisplay,
  repos: readonly SectionRepo[] | undefined
) {
  const coverage = display.listing?.coverage
  const membership = new Set([...(coverage?.current ?? []), ...(coverage?.lastStored ?? [])])
  const registrations = new Map(coverage?.registrations.map((entry) => [entry[0], entry]))
  const names = new Map<string, string>()
  const mismatched = new Map<string, string>()
  const visible = new Set<string>()
  for (const [key, , , name] of registrations.values()) {
    names.set(key, name)
  }
  if (coverage && repos) {
    for (const repo of repos) {
      if (repo.hiddenAt) {
        continue
      }
      const key = getRepoHostIdentity(repo)
      const stored = registrations.get(key)
      names.set(key, repo.displayName)
      if (
        visible.has(key) ||
        !stored ||
        stored[1] !== repo.path ||
        stored[2] !== (repo.projectGroupId ?? null)
      ) {
        mismatched.set(key, repo.displayName)
      }
      visible.add(key)
    }
    for (const [key, , , name] of registrations.values()) {
      if (!visible.has(key)) {
        mismatched.set(key, name)
      }
    }
    for (const key of mismatched.keys()) {
      membership.delete(key)
    }
  }
  return { coverage, membership, mismatched, registrations, names }
}
