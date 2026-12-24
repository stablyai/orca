import { resolve } from 'node:path'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { hasRemoteFilesystemOwner } from '../../filesystem/access/remote-filesystem-owner'

export type RegisteredOwner = {
  repoId: string
  listed: Set<string> | null
  /** The WSL distro whose Git produced `listed`; undefined is host Git. */
  listedWslDistro: string | undefined
  recovered: Set<string>
  aliases: Set<string>
  revision: number
  dirty: boolean
}

export function createRegisteredOwner(repoId: string, revision: number): RegisteredOwner {
  return {
    repoId,
    listed: null,
    listedWslDistro: undefined,
    recovered: new Set(),
    aliases: new Set(),
    revision,
    dirty: true
  }
}

/**
 * Record a rebuild's listing; returns whether it recorded new roots. A deferred listing (stopped distro,
 * failed Git scan) keeps the last roots but marks the owner dirty, even when a full rebuild relisted
 * a clean owner, so the next authorization miss lists it again instead of revoking its worktrees.
 * A moved project's recorded roots apply, but its owner stays dirty too, so Git lists it if it returns.
 */
export function applyOwnerListing(
  owner: RegisteredOwner,
  listing: {
    roots: Set<string>
    wslDistro: string | undefined
    recovered: Set<string>
    deferred?: true
    recorded?: true
  }
): boolean {
  if (listing.deferred) {
    owner.dirty = true
    return false
  }
  if (listing.recorded) {
    const unchanged =
      owner.listed?.size === listing.roots.size &&
      [...listing.roots].every((root) => owner.listed?.has(root))
    owner.listed = listing.roots
    owner.listedWslDistro = listing.wslDistro
    owner.dirty = true
    return !unchanged
  }
  owner.listed = listing.roots
  owner.listedWslDistro = listing.wslDistro
  owner.dirty = false
  owner.recovered = listing.recovered
  return true
}

export function getWorktreeRootOwnerKey(repo: Repo): string {
  return JSON.stringify([repo.id, resolve(repo.path), getRepoExecutionHostId(repo)])
}

// Apply the same host-owner allow-list to roots discovered by Git as to direct repo paths.
export function getLocalWorktreeRootOwners(repos: readonly Repo[]): Map<string, Repo> {
  return new Map(
    repos
      .filter((repo) => !hasRemoteFilesystemOwner(repo))
      .map((repo) => [getWorktreeRootOwnerKey(repo), repo])
  )
}

export function resolveWorktreeRootOwner(
  repos: readonly Repo[],
  repo: Repo | string,
  owners: ReadonlyMap<string, Repo>
): string | undefined {
  // ID-only callers are safe only when the entire catalog has one matching row.
  if (typeof repo === 'string') {
    const matches = repos.filter((candidate) => candidate.id === repo)
    if (matches.length !== 1) {
      return undefined
    }
    repo = matches[0]
  }
  const key = getWorktreeRootOwnerKey(repo)
  return !repo.connectionId && owners.has(key) ? key : undefined
}

export function pruneCoveredRecoveredRoots(
  recovered: Set<string>,
  listed: ReadonlySet<string> | null
): void {
  if (!listed) {
    return
  }
  for (const root of recovered) {
    if (listed.has(root)) {
      recovered.delete(root)
    }
  }
}

export function recordRecoveredWorktreeRoot(
  recovered: Set<string>,
  listed: ReadonlySet<string> | null,
  root: string,
  maxEntries: number
): void {
  if (!recovered.has(root) && recovered.size >= maxEntries) {
    pruneCoveredRecoveredRoots(recovered, listed)
    for (const oldest of recovered) {
      if (recovered.size < maxEntries) {
        break
      }
      recovered.delete(oldest)
    }
  }
  recovered.delete(root)
  recovered.add(root)
}
