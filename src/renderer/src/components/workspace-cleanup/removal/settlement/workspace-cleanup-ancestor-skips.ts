import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity
} from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  collectStrictAncestorPaths,
  StrictDescendantPathIndex
} from '@/lib/workspace/paths/strict-descendant-path-index'

// Ancestor skips remain provisional while blockers remove; authoritative settlement hardens or lifts them.
export type SkippedWorkspaceCleanupAncestor = {
  candidate: WorkspaceCleanupCandidate
  failure: WorkspaceCleanupFailure
  provisional: boolean
}

// WSL aliases and Unicode composition can make a parent's raw path longer than its child's.
export function createCleanupPathLengthOrder(candidates: readonly WorkspaceCleanupCandidate[]) {
  const lengths = new Map(
    candidates.map((candidate) => [
      candidate,
      normalizeRuntimePathForComparison(candidate.path).length
    ])
  )
  return (a: WorkspaceCleanupCandidate, b: WorkspaceCleanupCandidate) =>
    lengths.get(a)! - lengths.get(b)!
}

export function getSkippedAncestorMessage(provisional: boolean): string {
  return provisional
    ? translate(
        'auto.components.workspace.cleanup.backgroundRemoval.skippedPendingAncestor',
        'Skipped because a nested workspace has not finished removing.'
      )
    : translate(
        'auto.components.workspace.cleanup.backgroundRemoval.skippedAncestor',
        'Skipped because a nested workspace could not be removed.'
      )
}

export function isStrictWorkspaceCleanupDescendant(
  parent: WorkspaceCleanupCandidate,
  child: WorkspaceCleanupCandidate
): boolean {
  return (
    getWorkspaceCleanupCandidateHostId(parent) === getWorkspaceCleanupCandidateHostId(child) &&
    isStrictWorkspaceCleanupDescendantPath(parent.path, child.path)
  )
}

function isStrictWorkspaceCleanupDescendantPath(parentPath: string, childPath: string): boolean {
  return (
    normalizeRuntimePathForComparison(parentPath) !==
      normalizeRuntimePathForComparison(childPath) && isPathInsideOrEqual(parentPath, childPath)
  )
}

export function getWorkspaceCleanupCandidatePathKey(candidate: WorkspaceCleanupCandidate): string {
  return getWorkspaceCleanupHostIdentity(
    getWorkspaceCleanupCandidateHostId(candidate),
    normalizeRuntimePathForComparison(candidate.path)
  )
}

export function hasStrictWorkspaceCleanupAncestorIn(
  candidate: WorkspaceCleanupCandidate,
  ancestorPathKeys: ReadonlySet<string>
): boolean {
  if (ancestorPathKeys.size === 0) {
    return false
  }
  const hostId = getWorkspaceCleanupCandidateHostId(candidate)
  const normalizedPath = normalizeRuntimePathForComparison(candidate.path)
  for (const ancestorPath of collectStrictAncestorPaths(normalizedPath)) {
    if (ancestorPathKeys.has(getWorkspaceCleanupHostIdentity(hostId, ancestorPath))) {
      return true
    }
  }
  return false
}

export class WorkspaceCleanupBlockerIndex {
  private readonly descendants = new StrictDescendantPathIndex<WorkspaceCleanupCandidate>(
    getWorkspaceCleanupHostIdentity
  )
  private readonly candidateByIdentity = new Map<string, WorkspaceCleanupCandidate>()

  add(candidate: WorkspaceCleanupCandidate): void {
    if (this.descendants.add(candidate, getWorkspaceCleanupCandidateHostId(candidate))) {
      this.candidateByIdentity.set(getWorkspaceCleanupCandidateIdentity(candidate), candidate)
    }
  }

  remove(candidate: WorkspaceCleanupCandidate): void {
    if (!this.descendants.remove(candidate)) {
      return
    }
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    if (this.candidateByIdentity.get(identity) === candidate) {
      this.candidateByIdentity.delete(identity)
    }
  }

  clear(): void {
    this.descendants.clear()
    this.candidateByIdentity.clear()
  }

  findBlockingDescendants(parent: WorkspaceCleanupCandidate): WorkspaceCleanupCandidate[] {
    return this.descendants.findBlockingDescendants(
      parent.path,
      getWorkspaceCleanupCandidateHostId(parent)
    )
  }

  findByIdentity(identity: string): WorkspaceCleanupCandidate | undefined {
    return this.candidateByIdentity.get(identity)
  }

  values(): IterableIterator<WorkspaceCleanupCandidate> {
    return this.descendants.values()
  }
}
