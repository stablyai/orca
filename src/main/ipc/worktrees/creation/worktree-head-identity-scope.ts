import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

// Missing scope means unknown and requires a full read; only proven narrowing may skip metadata.

export type WorktreeHeadIdentityScope = {
  /** Re-enumerate `worktrees/`: an admin entry may have appeared or vanished. */
  listing: boolean
  primary: boolean
  /** Global signals, including event loss or rebaselines, require re-reading every entry's HEAD. */
  all: boolean
  /** Packed-refs updates can move branch OIDs without switching any worktree's HEAD symref. */
  packedRefs?: boolean
  /** Admin entry dir keys (see `headIdentityEntryKey`) whose head may have moved. */
  entryNames: ReadonlySet<string>
}

const NO_ENTRY_NAMES: ReadonlySet<string> = new Set<string>()

export const EMPTY_HEAD_IDENTITY_SCOPE: WorktreeHeadIdentityScope = Object.freeze({
  listing: false,
  primary: false,
  all: false,
  entryNames: NO_ENTRY_NAMES
})

export const FULL_HEAD_IDENTITY_SCOPE: WorktreeHeadIdentityScope = Object.freeze({
  listing: true,
  primary: true,
  all: true,
  entryNames: NO_ENTRY_NAMES
})

export const PACKED_REFS_HEAD_IDENTITY_SCOPE: WorktreeHeadIdentityScope = Object.freeze({
  listing: false,
  primary: true,
  all: false,
  packedRefs: true,
  entryNames: NO_ENTRY_NAMES
})

export const PRIMARY_HEAD_IDENTITY_SCOPE: WorktreeHeadIdentityScope = Object.freeze({
  listing: false,
  primary: true,
  all: false,
  entryNames: NO_ENTRY_NAMES
})

export const LISTING_HEAD_IDENTITY_SCOPE: WorktreeHeadIdentityScope = Object.freeze({
  listing: true,
  primary: false,
  all: false,
  entryNames: NO_ENTRY_NAMES
})

// Fold case and Unicode to match watcher/readdir names; overmatching costs a read, undermatching loses updates.
export function headIdentityEntryKey(name: string): string {
  return normalizeRuntimePathForComparison(name).toLowerCase()
}

export function headIdentityScopeForEntry(name: string): WorktreeHeadIdentityScope {
  return {
    listing: false,
    primary: false,
    all: false,
    entryNames: new Set([headIdentityEntryKey(name)])
  }
}

export function mergeHeadIdentityScopes(
  first: WorktreeHeadIdentityScope,
  second: WorktreeHeadIdentityScope
): WorktreeHeadIdentityScope {
  if (first.all) {
    return first
  }
  if (second.all) {
    return second
  }
  if (isEmptyHeadIdentityScope(second)) {
    return first
  }
  if (isEmptyHeadIdentityScope(first)) {
    return second
  }
  return {
    listing: first.listing || second.listing,
    primary: first.primary || second.primary,
    all: false,
    ...(first.packedRefs || second.packedRefs ? { packedRefs: true } : {}),
    entryNames: new Set([...first.entryNames, ...second.entryNames])
  }
}

export function isEmptyHeadIdentityScope(scope: WorktreeHeadIdentityScope): boolean {
  return (
    !scope.all &&
    !scope.listing &&
    !scope.primary &&
    !scope.packedRefs &&
    scope.entryNames.size === 0
  )
}
