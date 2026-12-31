import { UNKNOWN_WORKSPACE_PATH_MESSAGE } from '#shared/file-listing/markdown-document-listing-limits'
import { resolve } from 'node:path'
import {
  findRegisteredWorktreeRoot,
  findUncheckedWorktreeRepoId,
  hasDirtyRegisteredOwner,
  isRecordedLocalRoot,
  resolveRegisteredRootPath
} from './registered-worktree-root-match'
import type { Repo } from '#shared/repository/repo-types'
import type { RegisteredWorktreeRootStore as Store } from './registered-worktree-root-store'
import {
  listWorktreeRootsWithConcurrency,
  pruneCreatedWorktreeRoots
} from './registered-worktree-root-probes'
import {
  isDescendantOrEqualAsync,
  isDescendantOrEqualToAnyAsync,
  normalizeExistingPath
} from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  findOwnersListedThroughAnotherSource,
  shouldRelistOwner
} from './registered-worktree-root-relist-policy'
import {
  applyOwnerListing,
  createRegisteredOwner,
  getLocalWorktreeRootOwners,
  pruneCoveredRecoveredRoots,
  recordRecoveredWorktreeRoot,
  resolveWorktreeRootOwner,
  type RegisteredOwner
} from './registered-worktree-root-owner'

type RepoSource = Pick<Store, 'getRepos'>

const registeredWorktreeRoots = new Set<string>()
const registeredOwners = new Map<string, RegisteredOwner>()
const registeredWorktreeRootsRevisionByRepo = new Map<string, number>()
const CREATED_WORKTREE_ROOTS_MAX = 64
let revisionSequence = 0
let baseRevision = 0
let invalidationGeneration = 0
let registryStore: RepoSource | null = null
let currentOwners = new Map<string, Repo>()
let registeredWorktreeRootsDirty = true
let registeredWorktreeRootsRefresh: Promise<void> | null = null

function advanceOwner(owner: RegisteredOwner): void {
  owner.revision = ++revisionSequence
  owner.aliases.clear()
  registeredWorktreeRootsRevisionByRepo.set(owner.repoId, owner.revision)
}

function resolveOwnerForRepo(store: RepoSource, repo: Repo | string): RegisteredOwner | undefined {
  const repos = synchronizeOwners(store)
  const key = resolveWorktreeRootOwner(repos, repo, currentOwners)
  return key === undefined ? undefined : registeredOwners.get(key)
}

function relistOwners(owners: Iterable<RegisteredOwner>): void {
  for (const owner of owners) {
    owner.listed = null
    owner.dirty = true
    advanceOwner(owner)
  }
  refreshRegisteredWorktreeRoots()
  registeredWorktreeRootsDirty = true
}

function synchronizeOwners(store: RepoSource): Repo[] {
  const repos = store.getRepos()
  const owners = getLocalWorktreeRootOwners(repos)
  if (registryStore !== store) {
    registeredOwners.clear()
    registryStore = store
    invalidationGeneration++
  }
  let changed = currentOwners.size !== owners.size
  for (const [key, owner] of registeredOwners) {
    if (!owners.has(key)) {
      advanceOwner(owner)
      registeredOwners.delete(key)
      changed = true
    }
  }
  for (const [key, repo] of owners) {
    if (!registeredOwners.has(key)) {
      registeredOwners.set(key, createRegisteredOwner(repo.id, ++revisionSequence))
      changed = true
    }
  }
  currentOwners = owners
  if (changed) {
    refreshRegisteredWorktreeRoots()
  }
  registeredWorktreeRootsDirty = hasDirtyRegisteredOwner(registeredOwners.values())
  return repos
}

export function invalidateAuthorizedRootsCache(): void {
  invalidationGeneration++
  relistOwners(registeredOwners.values())
  baseRevision = ++revisionSequence
  registeredWorktreeRootsRevisionByRepo.clear()
}

/** `onlyDirty` is the ensure path; an explicit rebuild still re-lists every repo. */
export async function rebuildAuthorizedRootsCache(store: Store, onlyDirty = false): Promise<void> {
  synchronizeOwners(store)
  const generation = invalidationGeneration
  const pending = [...currentOwners]
    .map(([key, repo]) => ({
      key,
      repo,
      owner: registeredOwners.get(key),
      revision: registeredOwners.get(key)?.revision
    }))
    // Scope ensure rebuilds to dirty/unlisted owners instead of spawning Git for every repo.
    .filter((entry) => shouldRelistOwner(entry.owner, onlyDirty))
  const listings = await listWorktreeRootsWithConcurrency(
    store,
    pending.map((entry) => entry.repo)
  )
  const results = pending.map((entry, index) => ({ ...entry, ...listings[index] }))
  const isCurrent = (entry: (typeof pending)[number]): boolean =>
    generation === invalidationGeneration &&
    registeredOwners.get(entry.key) === entry.owner &&
    entry.owner?.revision === entry.revision
  synchronizeOwners(store)
  const pruned = await Promise.all(
    results.map(async (entry) => {
      if (!entry.owner || !isCurrent(entry)) {
        return null
      }
      const recovered = await pruneCreatedWorktreeRoots(entry.owner.recovered, entry)
      return { ...entry, recovered }
    })
  )
  synchronizeOwners(store)
  for (const entry of pruned) {
    // A fresh create or ownership change makes both the graph and absence probes obsolete.
    if (!entry || !entry.owner || !isCurrent(entry)) {
      continue
    }
    if (applyOwnerListing(entry.owner, entry)) {
      advanceOwner(entry.owner)
    }
  }
  refreshRegisteredWorktreeRoots()
  registeredWorktreeRootsDirty = hasDirtyRegisteredOwner(registeredOwners.values())
}

/** Dirty one known owner without advancing the global token fence; untouched owners keep their in-flight tokens. */
export function markAuthorizedRootsOwnerDirty(store: RepoSource, repo: Repo | string): boolean {
  const owner = resolveOwnerForRepo(store, repo)
  if (!owner) {
    return false
  }
  relistOwners([owner])
  return true
}

/** `listing.wslDistro` is the distro whose Git produced `worktreeRoots`; omitted is host Git. */
export function registerWorktreeRootsForRepo(
  store: Store,
  repo: Repo | string,
  worktreeRoots: string[],
  listing: { wslDistro?: string } = {}
): void {
  const owner = resolveOwnerForRepo(store, repo)
  if (!owner) {
    return
  }
  const listed = new Set<string>()
  for (let i = 0; i < worktreeRoots.length; i += 1) {
    listed.add(resolveRegisteredRootPath(worktreeRoots[i]))
  }
  owner.listed = listed
  owner.listedWslDistro = listing.wslDistro
  owner.listedFromSaved = false
  owner.stoppedDistro = undefined
  pruneCoveredRecoveredRoots(owner.recovered, listed)
  owner.dirty = false
  advanceOwner(owner)
  refreshRegisteredWorktreeRoots()
  registeredWorktreeRootsDirty = hasDirtyRegisteredOwner(registeredOwners.values())
}

/** Preserve directly confirmed creates when an unavailable listing cannot name them. */
export function registerCreatedWorktreeRoot(
  store: Store,
  repo: Repo | string,
  worktreeRoot: string
): void {
  const owner = resolveOwnerForRepo(store, repo)
  if (!owner) {
    return
  }
  recordRecoveredWorktreeRoot(
    owner.recovered,
    owner.listed,
    resolve(worktreeRoot),
    CREATED_WORKTREE_ROOTS_MAX
  )
  owner.dirty = true
  advanceOwner(owner)
  refreshRegisteredWorktreeRoots()
  registeredWorktreeRootsDirty = true
}

export function getRegisteredWorktreeRootsRevision(repoId: string): number {
  return registeredWorktreeRootsRevisionByRepo.get(repoId) ?? baseRevision
}

export class PendingRootsRefresh extends Error {
  constructor(readonly refresh: Promise<unknown>) {
    super('Workspace roots pending')
    // A cancelled reader may never reach the await outside its permit.
    void refresh.catch(() => {})
  }
}

export async function ensureAuthorizedRootsCache(
  store: Store,
  defer?: { listings: number }
): Promise<void> {
  synchronizeOwners(store)
  // Follow one superseded refresh; continuous catalog churn must not pin authorization forever.
  for (let attempt = 0; attempt < 2; attempt++) {
    // Runtime and WSL move changes have no direct invalidation; rederive after a superseded refresh to reject old listings.
    const drifted = findOwnersListedThroughAnotherSource(store, currentOwners, registeredOwners)
    if (drifted.length > 0) {
      relistOwners(drifted)
    }
    if (!registeredWorktreeRootsDirty) {
      break
    }
    if (!registeredWorktreeRootsRefresh) {
      registeredWorktreeRootsRefresh = rebuildAuthorizedRootsCache(store, true).finally(() => {
        registeredWorktreeRootsRefresh = null
      })
    }
    if (defer) {
      defer.listings++
      throw new PendingRootsRefresh(registeredWorktreeRootsRefresh)
    }
    await registeredWorktreeRootsRefresh
  }
}

export async function resolveRegisteredWorktreePath(
  worktreePath: string,
  store: Store
): Promise<string> {
  if (!worktreePath || worktreePath.includes('\0')) {
    throw new Error('Access denied: invalid worktree path')
  }
  synchronizeOwners(store)
  const resolvedTarget = resolve(worktreePath)
  if (
    registeredWorktreeRoots.has(resolvedTarget) ||
    isRecordedLocalRoot(resolvedTarget, currentOwners.values(), store)
  ) {
    return resolvedTarget
  }
  await ensureAuthorizedRootsCache(store)
  if (registeredWorktreeRoots.has(resolvedTarget)) {
    return resolvedTarget
  }
  const normalizedTarget = await normalizeExistingPath(resolvedTarget)
  synchronizeOwners(store)
  if (registeredWorktreeRoots.has(normalizedTarget)) {
    return normalizedTarget
  }
  throw new Error(UNKNOWN_WORKSPACE_PATH_MESSAGE)
}

function refreshRegisteredWorktreeRoots(): void {
  registeredWorktreeRoots.clear()
  for (const owner of registeredOwners.values()) {
    if (owner.listed) {
      for (const root of owner.listed) {
        registeredWorktreeRoots.add(root)
      }
    }
    for (const root of owner.recovered) {
      registeredWorktreeRoots.add(root)
    }
    for (const root of owner.aliases) {
      registeredWorktreeRoots.add(root)
    }
  }
}

/** The stopped distro whose Git alone can confirm the recorded worktree `targetPath` is in; else null. */
export function stoppedDistroOfUncheckedPath(targetPath: string, store: Store): string | null {
  synchronizeOwners(store)
  const distros = new Map<string, string>()
  for (const { repoId, stoppedDistro } of registeredOwners.values()) {
    if (stoppedDistro) {
      distros.set(repoId, stoppedDistro)
    }
  }
  if (distros.size === 0) {
    return null
  }
  const repoId = findUncheckedWorktreeRepoId(
    resolve(targetPath),
    distros,
    [...registeredWorktreeRoots],
    store
  )
  return repoId === null ? null : (distros.get(repoId) ?? null)
}

export function isRegisteredWorktreePath(targetPath: string, store: Store): Promise<boolean> {
  synchronizeOwners(store)
  return isDescendantOrEqualToAnyAsync(targetPath, registeredWorktreeRoots)
}

export async function isPathAllowedByCanonicalRegisteredRoot(
  targetPath: string,
  sourcePath: string | undefined,
  store: Store
): Promise<boolean> {
  if (!sourcePath) {
    return false
  }
  synchronizeOwners(store)
  const textualRoot = await findRegisteredWorktreeRoot(sourcePath, registeredWorktreeRoots)
  if (!textualRoot) {
    return false
  }
  // The root match can await a stat; take the owners and generation from the registry as it is now.
  synchronizeOwners(store)
  const generation = invalidationGeneration
  const owners = [...registeredOwners.values()]
    .filter(
      (owner) =>
        owner.listed?.has(textualRoot) ||
        owner.recovered.has(textualRoot) ||
        owner.aliases.has(textualRoot)
    )
    .map((owner) => ({ owner, revision: owner.revision }))
  const canonicalRoot = await normalizeExistingPath(textualRoot)
  const contained = await isDescendantOrEqualAsync(targetPath, canonicalRoot)
  synchronizeOwners(store)
  if (generation !== invalidationGeneration || !contained) {
    return false
  }
  let allowed = false
  for (const { owner, revision } of owners) {
    if (owner.revision !== revision) {
      continue
    }
    owner.aliases.add(canonicalRoot)
    allowed = true
  }
  if (allowed) {
    registeredWorktreeRoots.add(canonicalRoot)
  }
  return allowed
}
