import { getRepoHostIdentity } from '../../../../src/shared/repository/repo-host-identity'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { FilterState, SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import {
  worktreeDisplayAdmitted,
  worktreeDisplayEmpty,
  type HostWorktreeDisplay
} from '../catalog/host-worktree-display'

type Registration = readonly [key: string, path: string, group: string | null, name: string]
type RepoExpectation = { path: string; group: string | null; hidden: boolean }

type RepoContradiction = { name: string; expected: RepoExpectation | null | undefined }

export type HostRepoContradictions = ReadonlyMap<string, RepoContradiction>

const NO_CONTRADICTIONS: HostRepoContradictions = new Map()

function matchesRegistration(stored: Registration | undefined, expected: RepoExpectation | null) {
  return stored
    ? expected !== null && stored[1] === expected.path && stored[2] === expected.group
    : expected === null || expected.hidden
}

function compareRegistrations(
  registrations: ReadonlyMap<string, Registration>,
  repos: readonly SectionRepo[]
): HostRepoContradictions {
  const mismatched = new Map<string, RepoContradiction>()
  const known = new Set<string>()
  for (const repo of repos) {
    const key = getRepoHostIdentity(repo)
    const expected = {
      path: repo.path,
      group: repo.projectGroupId ?? null,
      hidden: Boolean(repo.hiddenAt)
    }
    if (known.has(key)) {
      mismatched.set(key, { name: repo.displayName, expected: undefined })
    } else if (!matchesRegistration(registrations.get(key), expected)) {
      mismatched.set(key, { name: repo.displayName, expected })
    }
    known.add(key)
  }
  for (const [key, , , name] of registrations.values()) {
    if (!known.has(key)) {
      mismatched.set(key, { name, expected: null })
    }
  }
  return mismatched.size ? mismatched : NO_CONTRADICTIONS
}

export function hostCatalogDependencies(
  display: Pick<HostWorktreeDisplay, 'source' | 'listing'>,
  repos: readonly SectionRepo[] | undefined,
  held: HostRepoContradictions = NO_CONTRADICTIONS
) {
  const coverage = display.listing?.coverage
  const membership = new Set([...(coverage?.current ?? []), ...(coverage?.lastStored ?? [])])
  const registrations = new Map(coverage?.registrations.map((entry) => [entry[0], entry]))
  const names = new Map<string, string>()
  for (const [key, , , name] of registrations.values()) {
    names.set(key, name)
  }
  const comparable = display.source === 'live' && coverage && !coverage.overflow
  let contradictions = held
  if (comparable && repos) {
    contradictions = compareRegistrations(registrations, repos)
  } else if (comparable && !display.listing?.truncated && held.size) {
    const unresolved = [...held].filter(
      ([key, { expected }]) =>
        expected === undefined || !matchesRegistration(registrations.get(key), expected)
    )
    if (unresolved.length !== held.size) {
      contradictions = unresolved.length ? new Map(unresolved) : NO_CONTRADICTIONS
    }
  }
  const mismatched = new Map<string, string>()
  if (comparable) {
    for (const [key, { name }] of contradictions) {
      mismatched.set(key, name)
      membership.delete(key)
    }
  }
  return { coverage, membership, mismatched, registrations, names, contradictions }
}

export function selectCatalogMembership(
  dependencies: ReturnType<typeof hostCatalogDependencies>,
  filters?: Pick<FilterState, 'filterRepoIds' | 'visibleHostIds'>
) {
  const { coverage, membership, mismatched, registrations } = dependencies
  const hosts = filters?.visibleHostIds && new Set<string>(filters.visibleHostIds)
  const selectedRepos = new Set(filters?.filterRepoIds)
  const selected = (key: string, repoId = key.slice(key.indexOf('\0') + 1)) => {
    const split = key.indexOf('\0')
    if (split === -1) {
      return !hosts || hosts.has(key.replace(/^host:/, ''))
    }
    return (
      (!hosts || hosts.has(key.slice(0, split))) &&
      (selectedRepos.size === 0 || selectedRepos.has(repoId) || !!projectGroupIdFromRepoId(repoId))
    )
  }
  const repoKeys = new Map<string, string[]>()
  for (const key of registrations.keys()) {
    const id = key.slice(key.indexOf('\0') + 1)
    if (selected(key, id)) {
      const keys = repoKeys.get(id) ?? []
      keys.push(key)
      repoKeys.set(id, keys)
    }
  }
  const complete =
    !!coverage &&
    !coverage.overflow &&
    !coverage.unknown.some(([key]) => selected(key)) &&
    ![...mismatched.keys()].some((key) => selected(key)) &&
    [...selectedRepos].every((id) => repoKeys.get(id)?.every((key) => membership.has(key)))
  return { repoKeys, complete, selected }
}

export function hostCatalogCanProveEmpty(
  display: HostWorktreeDisplay,
  dependencies: ReturnType<typeof hostCatalogDependencies>,
  filters: Pick<FilterState, 'filterRepoIds' | 'visibleHostIds'>,
  filtered: boolean
): boolean {
  if (!worktreeDisplayAdmitted(display) || display.failure || display.listing?.truncated) {
    return false
  }
  if (display.listing?.mode === 'legacy') {
    return worktreeDisplayEmpty(display) || (filtered && display.rows.length > 0)
  }
  return filtered
    ? selectCatalogMembership(dependencies, filters).complete
    : worktreeDisplayEmpty(display) && dependencies.mismatched.size === 0
}
