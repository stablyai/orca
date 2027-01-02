import { createHash } from 'node:crypto'
import { splitWorktreeId } from '#shared/worktree/id'
import { getPersistedWorktreeOwnerId } from '../../persistence/restoring-sessions/session-worktree-ownership'
import {
  recordLocalWorktreeMetadataPruneBump,
  type LocalWorktreeMetadataPruneBumpReason
} from './local-worktree-metadata-prune-bump-trace'

// Pruning scans all metadata: rerun on removal evidence, never on every listing poll (#17775).
// Ignore additions/updates: discovery writes metadata itself, and retaining extra rows is safe.

let pruneInputsGeneration = 0
// Never shrinks (even on forget) so a repo's generation stays monotonic for in-flight claims.
const repoBumpsByRepo = new Map<string, number>()
const observedGenerationByRepo = new Map<string, number>()
const listingFingerprintByRepo = new Map<string, string>()

/** Monotonic generation of a repo's prune inputs; advances on removals/unpins. */
export function getLocalWorktreeMetadataPruneInputsGeneration(repoId: string): number {
  return pruneInputsGeneration + (repoBumpsByRepo.get(repoId) ?? 0)
}

/** Unseen repos are due on their first scan. */
export function isLocalWorktreeMetadataPruneDue(repoId: string): boolean {
  return (
    observedGenerationByRepo.get(repoId) !== getLocalWorktreeMetadataPruneInputsGeneration(repoId)
  )
}

/** Claim before pruning so failures do not retry on every poll; new evidence rearms the pass. */
export function markLocalWorktreeMetadataPruneStarted(
  repoId: string,
  capturedGeneration = getLocalWorktreeMetadataPruneInputsGeneration(repoId)
): void {
  const existing = observedGenerationByRepo.get(repoId)
  if (existing === undefined || existing < capturedGeneration) {
    observedGenerationByRepo.set(repoId, capturedGeneration)
  }
}

export function requireLocalWorktreeMetadataPrune(repoId: string): void {
  observedGenerationByRepo.delete(repoId)
}

/** Deletions and released claims can unpin rows in any repo; invalidate globally. */
export function invalidateLocalWorktreeMetadataPruneInputs(
  reason: LocalWorktreeMetadataPruneBumpReason
): void {
  pruneInputsGeneration += 1
  recordLocalWorktreeMetadataPruneBump(reason, { kind: 'global' })
}

/** Owner claims pin only their own repo's rows; a bump, unlike a reset, survives earlier captures. */
export function invalidateLocalWorktreeMetadataPruneInputsForOwners(
  ownerKeys: Iterable<string | null | undefined>,
  reason: LocalWorktreeMetadataPruneBumpReason
): void {
  const repoIds = new Set<string>()
  for (const ownerKey of ownerKeys) {
    const worktreeId = getPersistedWorktreeOwnerId(ownerKey)
    const repoId = worktreeId ? splitWorktreeId(worktreeId)?.repoId : undefined
    if (repoId) {
      repoIds.add(repoId)
    }
  }
  if (repoIds.size === 0) {
    return
  }
  for (const repoId of repoIds) {
    repoBumpsByRepo.set(repoId, (repoBumpsByRepo.get(repoId) ?? 0) + 1)
  }
  recordLocalWorktreeMetadataPruneBump(reason, { kind: 'repos', repoCount: repoIds.size })
}

/** Changed Git listings catch worktree mutations that emitted no event. */
export function recordLocalWorktreeListingForPruneGate(
  repoId: string,
  worktreePaths: readonly string[],
  options: { rearmPrune?: boolean } = {}
): boolean {
  const sorted = [...worktreePaths].sort()
  const hash = createHash('sha256')
  hash.update(String(sorted.length))
  for (let i = 0; i < sorted.length; i += 1) {
    hash.update('\0')
    hash.update(sorted[i])
  }
  const fingerprint = hash.digest('base64')
  const previous = listingFingerprintByRepo.get(repoId)
  if (previous === fingerprint) {
    return false
  }
  listingFingerprintByRepo.set(repoId, fingerprint)
  // First listings are already due; rearming would duplicate their pass.
  if (previous === undefined) {
    return false
  }
  if (options.rearmPrune !== false) {
    requireLocalWorktreeMetadataPrune(repoId)
  }
  return true
}

function forgetLocalWorktreeMetadataPruneGate(repoId: string): void {
  observedGenerationByRepo.delete(repoId)
  listingFingerprintByRepo.delete(repoId)
}

/** Removing either local or remote ownership can unpin metadata in other repos. */
export function retireLocalWorktreeMetadataPruneStateForRepo(
  repoId: string,
  hostId: string | null
): void {
  if (hostId === null) {
    forgetLocalWorktreeMetadataPruneGate(repoId)
  }
  invalidateLocalWorktreeMetadataPruneInputs('repo-retired')
}
