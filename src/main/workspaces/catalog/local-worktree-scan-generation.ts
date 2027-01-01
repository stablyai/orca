import { randomUUID } from 'node:crypto'
import type { WorktreeCatalogVersion } from '#shared/worktree/catalog/catalog-version'

const generationByRepoId = new Map<string, number>()
let generationSequence = 0
let mutationRevision = 0
// A new epoch lets clients distinguish a host restart from older catalog publications.
const LOCAL_WORKTREE_CATALOG_EPOCH = randomUUID()

export function localWorktreeCatalogVersionAt(generation: number): WorktreeCatalogVersion {
  return { epoch: LOCAL_WORKTREE_CATALOG_EPOCH, sequence: generation }
}

export function getLocalWorktreeCatalogVersion(repoId: string): WorktreeCatalogVersion {
  return localWorktreeCatalogVersionAt(getLocalWorktreeScanGeneration(repoId))
}

export function getLocalWorktreeScanGeneration(repoId: string): number {
  const existing = generationByRepoId.get(repoId)
  if (existing !== undefined) {
    return existing
  }
  const generation = ++generationSequence
  generationByRepoId.set(repoId, generation)
  return generation
}

const routeInputListeners = new Set<() => void>()
const bumpedRepoListeners = new Set<(repoId: string) => void>()
const forgottenRepoListeners = new Set<(repoId: string, repoPath?: string) => void>()
let routeInputsRevision = 0
let routeInputNotificationQueued = false

/** Repo, project and runtime-setting writes change which route runs a repo's Git; listeners run after the write. */
export function onWorktreeRouteInputsChanged(listener: () => void): void {
  routeInputListeners.add(listener)
}

export function onLocalWorktreeScanGenerationBumped(listener: (repoId: string) => void): void {
  bumpedRepoListeners.add(listener)
}

export function onLocalWorktreeScanGenerationForgotten(
  listener: (repoId: string, repoPath?: string) => void
): void {
  forgottenRepoListeners.add(listener)
}

/** Advances synchronously so readers never trust a route snapshot taken before the write. */
export function getWorktreeRouteInputsRevision(): number {
  return routeInputsRevision
}

export function markWorktreeRouteInputsChanged(): void {
  routeInputsRevision += 1
  if (routeInputListeners.size > 0 && !routeInputNotificationQueued) {
    routeInputNotificationQueued = true
    queueMicrotask(() => {
      routeInputNotificationQueued = false
      for (const listener of routeInputListeners) {
        listener()
      }
    })
  }
}

export function bumpLocalWorktreeScanGeneration(repoId: string): void {
  generationByRepoId.set(repoId, ++generationSequence)
  mutationRevision += 1
  markWorktreeRouteInputsChanged()
  for (const listener of bumpedRepoListeners) {
    listener(repoId)
  }
}

function forgetLocalWorktreeScanGeneration(repoId: string, repoPath?: string): void {
  generationByRepoId.delete(repoId)
  for (const listener of forgottenRepoListeners) {
    listener(repoId, repoPath)
  }
}

export function retireLocalWorktreeScanGeneration(repoId: string, repoPath?: string): void {
  bumpLocalWorktreeScanGeneration(repoId)
  forgetLocalWorktreeScanGeneration(repoId, repoPath)
}

/** Same-process mutation counter; unlike generationSequence, reads cannot advance it. */
export function getWorktreeScanMutationRevision(): number {
  return mutationRevision
}

export function isLocalWorktreeScanGenerationCurrent(repoId: string, generation: number): boolean {
  return getLocalWorktreeScanGeneration(repoId) === generation
}
