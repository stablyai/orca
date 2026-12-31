import { WorktreeCreateCollisionError } from '#shared/new-workspace/worktree-create-collision'
import { isSafeGitRefName } from '#shared/git/status/git-status-upstream-ref'
import { resolveConfiguredRemoteBranchName } from '../snapshot/branch-ref-snapshot-data'

export type BranchNamespaceConflictScope = 'local' | 'remote'

export function foldGitRefNameCase(name: string): string {
  return name.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD')
}

export function branchBlockedReason(
  branchName: string,
  blockingBranchName: string,
  conflictKind: BranchNamespaceConflictScope = 'local'
): string {
  const scope = conflictKind === 'remote' ? 'existing remote branch' : 'existing branch'
  return `Branch "${branchName}" is blocked by ${scope} "${blockingBranchName}".`
}

export class BranchNamespaceConflictError extends WorktreeCreateCollisionError {
  readonly branchName: string
  readonly blockingBranchName: string
  readonly conflictKind: BranchNamespaceConflictScope

  constructor(
    branchName: string,
    blockingBranchName: string,
    conflictKind: BranchNamespaceConflictScope = 'local'
  ) {
    super(
      `${branchBlockedReason(branchName, blockingBranchName, conflictKind)} Pick a different branch name.`
    )
    this.name = 'BranchNamespaceConflictError'
    this.branchName = branchName
    this.blockingBranchName = blockingBranchName
    this.conflictKind = conflictKind
  }
}

export function getBranchAncestorNames(branchName: string): string[] {
  const segments = branchName.split('/')
  const ancestors: string[] = []
  for (let index = 1; index < segments.length; index += 1) {
    ancestors.push(segments.slice(0, index).join('/'))
  }
  return ancestors
}

/** Checks every spelling in `branchNames`; the first is the branch being created. */
export function buildRemoteBranchConflictRefs(
  remoteNames: readonly string[],
  branchNames: readonly string[],
  allowedBaseRef: string | undefined
): string[] {
  const refs = new Set<string>()
  for (const branchName of branchNames) {
    for (const remoteName of remoteNames) {
      const ref = `refs/remotes/${remoteName}/${branchName}`
      // Prefer the longest configured remote prefix when names overlap.
      if (
        !isSafeGitRefName(ref) ||
        resolveConfiguredRemoteBranchName(ref, remoteNames) !== branchName
      ) {
        continue
      }
      // Matching the checkout base is allowed even when multiple remotes carry the same branch.
      if (branchName === branchNames[0] && isAllowedRemoteBaseRef(ref, allowedBaseRef)) {
        return []
      }
      refs.add(ref)
    }
  }
  return [...refs]
}

function isAllowedRemoteBaseRef(refName: string, allowedBaseRef: string | undefined): boolean {
  if (!allowedBaseRef) {
    return false
  }
  const normalizedAllowedRef = allowedBaseRef.startsWith('refs/remotes/')
    ? allowedBaseRef
    : `refs/remotes/${allowedBaseRef}`
  return refName === normalizedAllowedRef
}

export function buildRemoteAncestorConflictRefs(
  remoteNames: readonly string[],
  branchNames: readonly string[]
): Map<string, string> {
  const refs = new Map<string, string>()
  for (const ancestor of branchNames.flatMap(getBranchAncestorNames)) {
    for (const remoteName of remoteNames) {
      const ref = `refs/remotes/${remoteName}/${ancestor}`
      if (
        refs.has(ref) ||
        !isSafeGitRefName(ref) ||
        resolveConfiguredRemoteBranchName(ref, remoteNames) !== ancestor
      ) {
        continue
      }
      refs.set(ref, ancestor)
    }
  }
  return refs
}

/** Replace the slash after a blocking ancestor branch with `-` to turn a D/F conflict into a sibling ref. */
export function flattenBlockedBranchSegment(
  branchName: string,
  blockingBranchName: string
): string | null {
  const segments = branchName.split('/')
  const blockingSegments = blockingBranchName.split('/')
  if (segments.length <= blockingSegments.length) {
    return null
  }
  const prefix = segments.slice(0, blockingSegments.length).join('/')
  if (foldGitRefNameCase(prefix) !== foldGitRefNameCase(blockingBranchName)) {
    return null
  }
  const merged = `${segments[blockingSegments.length - 1]}-${segments[blockingSegments.length]}`
  return [
    ...segments.slice(0, blockingSegments.length - 1),
    merged,
    ...segments.slice(blockingSegments.length + 1)
  ].join('/')
}

/** Repeatedly flatten blocked ancestor slashes until the candidate is free of D/F parent conflicts. */
export async function resolveBranchConflictOrFlatten<T extends BranchNamespaceConflictScope>(args: {
  branchName: string
  /** `branchName` before its prefix took the repo's stored case; flattened in step with it. */
  configuredBranchName: string
  checkConflict: (candidateBranch: string, configuredBranch: string) => Promise<T | null>
}): Promise<{ branchName: string; conflict: T | null }> {
  let candidate = args.branchName
  let configured = args.configuredBranchName
  const seen = new Set<string>([candidate])
  for (;;) {
    try {
      const conflict = await args.checkConflict(candidate, configured)
      return { branchName: candidate, conflict }
    } catch (error) {
      if (!(error instanceof BranchNamespaceConflictError)) {
        throw error
      }
      const flattened = flattenBlockedBranchSegment(candidate, error.blockingBranchName)
      if (!flattened || seen.has(flattened)) {
        throw error
      }
      seen.add(flattened)
      candidate = flattened
      configured = flattenBlockedBranchSegment(configured, error.blockingBranchName) ?? flattened
    }
  }
}
