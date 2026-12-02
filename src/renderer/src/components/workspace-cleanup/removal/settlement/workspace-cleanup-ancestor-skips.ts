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

const SLASH_CHAR_CODE = '/'.charCodeAt(0)
const COLON_CHAR_CODE = ':'.charCodeAt(0)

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

function isAsciiLetter(charCode: number): boolean {
  return (charCode >= 65 && charCode <= 90) || (charCode >= 97 && charCode <= 122)
}

/** Every normalized parent path R !== C for which isPathInsideOrEqual(R, C) holds. */
function collectStrictAncestorPaths(normalizedPath: string): string[] {
  const ancestors: string[] = []
  let hasRootSlash = false
  for (let i = 0; i < normalizedPath.length; i += 1) {
    if (normalizedPath.charCodeAt(i) !== SLASH_CHAR_CODE) {
      continue
    }
    const prefix = normalizedPath.slice(0, i)
    if (prefix === '/') {
      hasRootSlash = true
    }
    ancestors.push(prefix)
  }
  if (
    !hasRootSlash &&
    normalizedPath.length > 1 &&
    normalizedPath.charCodeAt(0) === SLASH_CHAR_CODE
  ) {
    ancestors.push('/')
  }
  if (
    normalizedPath.length > 3 &&
    normalizedPath.charCodeAt(1) === COLON_CHAR_CODE &&
    normalizedPath.charCodeAt(2) === SLASH_CHAR_CODE &&
    isAsciiLetter(normalizedPath.charCodeAt(0))
  ) {
    ancestors.push(normalizedPath.slice(0, 3))
  }
  return ancestors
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

/** Host-qualified ancestor index: O(depth) add/remove and O(path length + matching descendants) lookup instead of scanning all failed rows. */
export class WorkspaceCleanupBlockerIndex {
  private readonly keysByCandidate = new Map<WorkspaceCleanupCandidate, readonly string[]>()
  private readonly descendantsByAncestor = new Map<string, Set<WorkspaceCleanupCandidate>>()
  private readonly candidateByIdentity = new Map<string, WorkspaceCleanupCandidate>()

  add(candidate: WorkspaceCleanupCandidate): void {
    if (this.keysByCandidate.has(candidate)) {
      return
    }
    const hostId = getWorkspaceCleanupCandidateHostId(candidate)
    const normalizedPath = normalizeRuntimePathForComparison(candidate.path)
    const ancestorKeys = collectStrictAncestorPaths(normalizedPath).map((ancestorPath) =>
      getWorkspaceCleanupHostIdentity(hostId, ancestorPath)
    )
    this.keysByCandidate.set(candidate, ancestorKeys)
    this.candidateByIdentity.set(getWorkspaceCleanupCandidateIdentity(candidate), candidate)
    for (const key of ancestorKeys) {
      let bucket = this.descendantsByAncestor.get(key)
      if (!bucket) {
        bucket = new Set()
        this.descendantsByAncestor.set(key, bucket)
      }
      bucket.add(candidate)
    }
  }

  remove(candidate: WorkspaceCleanupCandidate): void {
    const ancestorKeys = this.keysByCandidate.get(candidate)
    if (!ancestorKeys) {
      return
    }
    this.keysByCandidate.delete(candidate)
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    if (this.candidateByIdentity.get(identity) === candidate) {
      this.candidateByIdentity.delete(identity)
    }
    for (const key of ancestorKeys) {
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

  clear(): void {
    this.keysByCandidate.clear()
    this.descendantsByAncestor.clear()
    this.candidateByIdentity.clear()
  }

  findBlockingDescendants(parent: WorkspaceCleanupCandidate): WorkspaceCleanupCandidate[] {
    const bucket = this.descendantsByAncestor.get(getWorkspaceCleanupCandidatePathKey(parent))
    return bucket && bucket.size > 0 ? Array.from(bucket) : []
  }

  findByIdentity(identity: string): WorkspaceCleanupCandidate | undefined {
    return this.candidateByIdentity.get(identity)
  }

  values(): IterableIterator<WorkspaceCleanupCandidate> {
    return this.keysByCandidate.keys()
  }
}
