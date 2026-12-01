import { win32 } from 'node:path'
import { lstatBigInt } from '../../filesystem/asar-transparent-fs'
import { toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { getPathOps } from './worktree-removal-home-guard'

// `/iu` applies full Unicode case folding so names like `.orca-worktree-traſh` or `.orca-worKtree-trash` match too.
const RESERVED_TRASH_LEAF_PATTERN = /^(?:\.orca-worktree-trash|wt-\d+-[0-9a-f]{8})$/iu
const WINDOWS_SHORT_NAME_SEGMENT_PATTERN = /~[0-9]+(?:[./\\]|$)/

export type VerifiedDirectoryStep = {
  path: string
  /** `dev:ino` observed when this directory was admitted. */
  identity?: string
  /** Trash container/entry leaves are never admitted roots, so they need no root-alias scan unless a root shares that name. */
  skipAliasScan?: boolean
}

export type WorktreeTrashSweepRoot = {
  path: string
  /** Real-directory chain from the admitted base root down to `path` with `dev:ino` captured at collection time. */
  verifiedChain: readonly VerifiedDirectoryStep[]
}

export type WorktreeTrashSweepRootInput = string | WorktreeTrashSweepRoot

export type PinnedDirectoryIdentities = {
  exact: Map<string, string | null>
  /** NFC + symmetric Unicode case-folded index for O(1) live alias checks (`ſ`/`s`, `K`/`k`, `ß`/`ẞ`, NFD/NFC, `\\?\`). */
  byFolded: Map<string, Map<string, string | null>>
  /** Subset of pinned paths containing a Windows 8.3 short-name segment (e.g. `LONGPR~1`). */
  shortNamePins: Map<string, string | null>
  /** Current inodes observed at pinned paths whose identity changed or conflicted; O(1) alias rejection. */
  revokedIdentities: Set<string>
  /** True only if an admitted root itself has a basename matching `.orca-worktree-trash` or `wt-*` (Unicode case-insensitively). */
  hasReservedLeafPin: boolean
}

export function createPinnedDirectoryIdentities(): PinnedDirectoryIdentities {
  return {
    exact: new Map(),
    byFolded: new Map(),
    shortNamePins: new Map(),
    revokedIdentities: new Set(),
    hasReservedLeafPin: false
  }
}

export function normalizeSweepPath(targetPath: string): string {
  // On Windows, a single leading backslash (`\workspaces`) is drive-root-relative, not POSIX.
  if (process.platform === 'win32' && targetPath.startsWith('\\')) {
    return win32.resolve(targetPath)
  }
  return getPathOps(targetPath).resolve(targetPath)
}

function stripWin32ExtendedPrefix(normalizedPath: string): string {
  if (normalizedPath.startsWith('\\\\?\\UNC\\') || normalizedPath.startsWith('\\\\?\\unc\\')) {
    return `\\\\${normalizedPath.slice(8)}`
  }
  if (normalizedPath.startsWith('\\\\?\\')) {
    return normalizedPath.slice(4)
  }
  return normalizedPath
}

function foldSweepPath(normalizedPath: string): string {
  // Lower -> upper -> lower after NFC symmetrically folds Unicode pairs like `ß`/`ẞ` (`ss`), `ſ`/`s`, and `K`/`k` in O(1).
  return stripWin32ExtendedPrefix(normalizedPath)
    .normalize('NFC')
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()
}

export function makeVerifiedStep(path: string, identity: string): VerifiedDirectoryStep {
  return identity ? { path, identity } : { path }
}

/** Verify a path is a real non-symlink directory and return its `dev:ino` identity, or null on symlink/non-dir/error. */
export async function readRealDirectoryIdentity(targetPath: string): Promise<string | null> {
  try {
    // Strip trailing slashes first: POSIX lstat("link/") follows the symlink instead of inspecting it.
    const stats = await lstatBigInt(toHostRemovalPath(normalizeSweepPath(targetPath)))
    if (
      !stats.isDirectory() ||
      (typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink())
    ) {
      return null
    }
    return stats.dev !== undefined && stats.ino !== undefined ? `${stats.dev}:${stats.ino}` : ''
  } catch {
    return null
  }
}

export function recordPinnedIdentity(
  pins: PinnedDirectoryIdentities,
  targetPath: string,
  identity: string | undefined
): void {
  if (!identity) {
    return
  }
  const key = normalizeSweepPath(targetPath)
  const existing = pins.exact.get(key)
  const next = existing === undefined || existing === identity ? identity : null
  pins.exact.set(key, next)

  const foldedKey = foldSweepPath(key)
  let foldedBucket = pins.byFolded.get(foldedKey)
  if (!foldedBucket) {
    foldedBucket = new Map()
    pins.byFolded.set(foldedKey, foldedBucket)
  }
  foldedBucket.set(key, next)

  if (WINDOWS_SHORT_NAME_SEGMENT_PATTERN.test(key)) {
    pins.shortNamePins.set(key, next)
  }
  if (RESERVED_TRASH_LEAF_PATTERN.test(getPathOps(key).basename(key))) {
    pins.hasReservedLeafPin = true
  }
}

/** Probe each pinned path once in O(R) to record revoked inodes for O(1) alias checks during discovery. */
export async function resolvePinnedDirectoryStates(
  pins: PinnedDirectoryIdentities,
  signal?: AbortSignal
): Promise<void> {
  for (const [pinnedPath, pinnedIdentity] of pins.exact) {
    if (signal?.aborted) {
      break
    }
    const current = await readRealDirectoryIdentity(pinnedPath)
    if (!current) {
      continue
    }
    if (pinnedIdentity === null || current !== pinnedIdentity) {
      pins.revokedIdentities.add(current)
    }
  }
}

export function applyPinnedIdentities(
  steps: readonly VerifiedDirectoryStep[],
  pins: PinnedDirectoryIdentities
): VerifiedDirectoryStep[] | null {
  const pinned: VerifiedDirectoryStep[] = []
  for (const step of steps) {
    const known = pins.exact.get(normalizeSweepPath(step.path))
    if (known === null) {
      return null
    }
    const identity = step.identity ?? known
    pinned.push({
      path: step.path,
      ...(identity ? { identity } : {}),
      ...(step.skipAliasScan ? { skipAliasScan: true } : {})
    })
  }
  return pinned
}

async function hasConflictingLiveAlias(
  normalized: string,
  identity: string,
  pins: PinnedDirectoryIdentities
): Promise<boolean> {
  const checked = new Set<string>([normalized])
  const probePin = async (pinnedPath: string, pinnedIdentity: string | null): Promise<boolean> => {
    if (checked.has(pinnedPath)) {
      return false
    }
    checked.add(pinnedPath)
    const aliasCurrent = await readRealDirectoryIdentity(pinnedPath)
    return aliasCurrent === identity && (pinnedIdentity === null || identity !== pinnedIdentity)
  }

  const foldedBucket = pins.byFolded.get(foldSweepPath(normalized))
  if (foldedBucket) {
    for (const [pinnedPath, pinnedIdentity] of foldedBucket) {
      if (await probePin(pinnedPath, pinnedIdentity)) {
        return true
      }
    }
  }
  const extraPins = WINDOWS_SHORT_NAME_SEGMENT_PATTERN.test(normalized)
    ? pins.exact
    : pins.shortNamePins
  for (const [pinnedPath, pinnedIdentity] of extraPins) {
    if (await probePin(pinnedPath, pinnedIdentity)) {
      return true
    }
  }
  return false
}

/** Re-verify every directory component from the admitted root down to the target right before touching it. */
export async function verifyDirectoryChain(
  steps: readonly VerifiedDirectoryStep[],
  pins?: PinnedDirectoryIdentities,
  options?: { checkAllAliases?: boolean }
): Promise<VerifiedDirectoryStep[] | null> {
  if (steps.length === 0) {
    return null
  }
  const bound: VerifiedDirectoryStep[] = []
  const unpinnedAliasCandidates: { normalized: string; identity: string }[] = []
  for (const step of steps) {
    const identity = await readRealDirectoryIdentity(step.path)
    if (identity === null) {
      return null
    }
    if (step.identity && identity !== step.identity) {
      return null
    }
    const normalized = normalizeSweepPath(step.path)
    let hasExactPin = false
    if (pins) {
      const exactPin = pins.exact.get(normalized)
      hasExactPin = exactPin !== undefined
      if (exactPin === null || (exactPin && identity !== exactPin)) {
        return null
      }
      if (identity && pins.revokedIdentities.has(identity)) {
        return null
      }
    }
    const canSkipAliasScan = Boolean(step.skipAliasScan && !pins?.hasReservedLeafPin)
    if (!canSkipAliasScan && !step.identity && !hasExactPin) {
      unpinnedAliasCandidates.push({ normalized, identity })
    }
    bound.push({
      path: step.path,
      ...(step.identity ? { identity: step.identity } : {}),
      ...(step.skipAliasScan ? { skipAliasScan: true } : {})
    })
  }
  if (options?.checkAllAliases && pins && unpinnedAliasCandidates.length > 0) {
    for (const { normalized, identity } of unpinnedAliasCandidates) {
      if (await hasConflictingLiveAlias(normalized, identity, pins)) {
        return null
      }
    }
  }
  return bound
}
