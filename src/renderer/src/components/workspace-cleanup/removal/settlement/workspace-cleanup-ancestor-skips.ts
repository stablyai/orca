import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import { getWorkspaceCleanupCandidateHostId } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'

// Ancestor skips remain provisional while blockers remove; authoritative settlement hardens or lifts them.
export type SkippedWorkspaceCleanupAncestor = {
  candidate: WorkspaceCleanupCandidate
  failure: WorkspaceCleanupFailure
  provisional: boolean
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

function strictAncestorKeys(hostKey: string, normalizedPath: string): string[] {
  const keys: string[] = []
  let cursor = normalizedPath
  while (cursor.length > 1) {
    const slash = cursor.lastIndexOf('/')
    if (slash === -1) {
      break
    }
    const parent =
      slash === 0
        ? '/'
        : slash === 2 && cursor[1] === ':'
          ? cursor.slice(0, 3)
          : cursor.slice(0, slash)
    if (parent === cursor) {
      break
    }
    keys.push(`${hostKey}\0${parent}`)
    if (parent === '/' || (parent.length === 3 && parent[1] === ':' && parent[2] === '/')) {
      break
    }
    cursor = parent
  }
  return keys
}

/** O(depth) host-qualified ancestry index so bulk cleanup checks blockers in O(1) instead of scanning all failed rows. */
export class WorkspaceCleanupBlockerIndex {
  private readonly descendantsByAncestor = new Map<string, Set<WorkspaceCleanupCandidate>>()

  add(candidate: WorkspaceCleanupCandidate): void {
    const hostKey = getWorkspaceCleanupCandidateHostId(candidate) ?? ''
    const normalized = normalizeRuntimePathForComparison(candidate.path)
    for (const key of strictAncestorKeys(hostKey, normalized)) {
      let bucket = this.descendantsByAncestor.get(key)
      if (!bucket) {
        bucket = new Set()
        this.descendantsByAncestor.set(key, bucket)
      }
      bucket.add(candidate)
    }
  }

  remove(candidate: WorkspaceCleanupCandidate): void {
    const hostKey = getWorkspaceCleanupCandidateHostId(candidate) ?? ''
    const normalized = normalizeRuntimePathForComparison(candidate.path)
    for (const key of strictAncestorKeys(hostKey, normalized)) {
      const bucket = this.descendantsByAncestor.get(key)
      if (!bucket) {
        continue
      }
      bucket.delete(candidate)
      if (bucket.size === 0) {
        this.descendantsByAncestor.delete(key)
      }
    }
  }

  findBlockingDescendants(parent: WorkspaceCleanupCandidate): WorkspaceCleanupCandidate[] {
    const hostKey = getWorkspaceCleanupCandidateHostId(parent) ?? ''
    const bucket = this.descendantsByAncestor.get(
      `${hostKey}\0${normalizeRuntimePathForComparison(parent.path)}`
    )
    if (!bucket || bucket.size === 0) {
      return []
    }
    const blockers: WorkspaceCleanupCandidate[] = []
    for (const child of bucket) {
      if (isStrictWorkspaceCleanupDescendant(parent, child)) {
        blockers.push(child)
      }
    }
    return blockers
  }
}
