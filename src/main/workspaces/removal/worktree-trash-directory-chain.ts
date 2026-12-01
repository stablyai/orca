import { win32 } from 'node:path'
import { lstatBigInt, realpath } from '../../filesystem/asar-transparent-fs'
import { toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'
import { getPathOps } from './worktree-removal-home-guard'

export type VerifiedDirectoryStep = {
  path: string
  /** `dev:ino` observed when this directory was admitted. */
  identity?: string
  /** OS-canonical path resolved via `realpath` after `lstatBigInt` confirmed a real non-symlink directory. */
  canonicalPath?: string
}

export type WorktreeTrashSweepRoot = {
  path: string
  /** Real-directory chain from the admitted base root down to `path` with `dev:ino` captured at collection time. */
  verifiedChain: readonly VerifiedDirectoryStep[]
}

export type WorktreeTrashSweepRootInput = string | WorktreeTrashSweepRoot

export type PinnedDirectoryIdentities = {
  exact: Map<string, string | null>
  /** OS-canonical paths indexed by symmetric NFC+case fold for O(1) alias lookup (case, Unicode, 8.3 short names, `\\?\`). */
  byCanonicalFold: Map<string, Map<string, string | null>>
  /** Current inodes observed at pinned paths whose identity changed or conflicted; O(1) alias rejection. */
  revokedIdentities: Set<string>
}

export function createPinnedDirectoryIdentities(): PinnedDirectoryIdentities {
  return { exact: new Map(), byCanonicalFold: new Map(), revokedIdentities: new Set() }
}

export function normalizeSweepPath(targetPath: string): string {
  // On Windows, a single leading backslash (`\workspaces`) is drive-root-relative, not POSIX.
  if (process.platform === 'win32' && targetPath.startsWith('\\')) {
    return win32.resolve(targetPath)
  }
  return getPathOps(targetPath).resolve(targetPath)
}

function foldCanonicalPath(canonicalPath: string): string {
  // Strip Win32 extended prefixes (`\\?\`, `\\?\UNC\` case-insensitively), then symmetric NFC + case fold + NFC.
  return stripWin32LongPathPrefix(canonicalPath)
    .normalize('NFC')
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()
    .normalize('NFC')
}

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

/** Verify a path is a real non-symlink directory and resolve its `dev:ino` and OS-canonical path. */
export async function readVerifiedDirectoryStep(
  targetPath: string
): Promise<VerifiedDirectoryStep | null> {
  const normalized = normalizeSweepPath(targetPath)
  const hostPath = toHostRemovalPath(normalized)
  const identity = await readRealDirectoryIdentity(normalized)
  if (identity === null) {
    return null
  }
  let canonicalPath: string
  try {
    canonicalPath = await realpath(hostPath)
  } catch {
    return null
  }
  return {
    path: normalized,
    ...(identity ? { identity } : {}),
    canonicalPath
  }
}

export function recordPinnedIdentity(
  pins: PinnedDirectoryIdentities,
  step: VerifiedDirectoryStep
): void {
  if (!step.identity) {
    return
  }
  const key = normalizeSweepPath(step.path)
  const existing = pins.exact.get(key)
  const next = existing === undefined || existing === step.identity ? step.identity : null
  pins.exact.set(key, next)

  const canonical = step.canonicalPath ? normalizeSweepPath(step.canonicalPath) : key
  const foldedKey = foldCanonicalPath(canonical)
  let bucket = pins.byCanonicalFold.get(foldedKey)
  if (!bucket) {
    bucket = new Map()
    pins.byCanonicalFold.set(foldedKey, bucket)
  }
  const existingCanonical = bucket.get(canonical)
  const nextCanonical =
    existingCanonical === undefined || existingCanonical === step.identity ? step.identity : null
  bucket.set(canonical, nextCanonical)
}

/** Probe each pinned path once in O(R) to record revoked inodes for O(1) alias checks. */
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
      ...(step.canonicalPath ? { canonicalPath: step.canonicalPath } : {})
    })
  }
  return pinned
}

async function hasConflictingCanonicalPin(
  canonicalPath: string,
  identity: string,
  pins: PinnedDirectoryIdentities
): Promise<boolean> {
  const normalizedCanonical = normalizeSweepPath(canonicalPath)
  const bucket = pins.byCanonicalFold.get(foldCanonicalPath(normalizedCanonical))
  if (!bucket) {
    return false
  }
  for (const [pinnedCanonical, pinnedIdentity] of bucket) {
    if (pinnedCanonical === normalizedCanonical) {
      if (pinnedIdentity === null || (pinnedIdentity && identity !== pinnedIdentity)) {
        return true
      }
      continue
    }
    const aliasCurrent = await readRealDirectoryIdentity(pinnedCanonical)
    if (aliasCurrent === identity && (pinnedIdentity === null || identity !== pinnedIdentity)) {
      return true
    }
  }
  return false
}

/** Re-verify every directory component from the admitted root down to the target right before touching it, in O(1) per step. */
export async function verifyDirectoryChain(
  steps: readonly VerifiedDirectoryStep[],
  pins?: PinnedDirectoryIdentities
): Promise<boolean> {
  if (steps.length === 0) {
    return false
  }
  for (const step of steps) {
    const current = await readVerifiedDirectoryStep(step.path)
    if (!current) {
      return false
    }
    const identity = current.identity ?? ''
    if (step.identity && identity !== step.identity) {
      return false
    }
    if (!pins) {
      continue
    }
    const exactPin = pins.exact.get(current.path)
    if (exactPin === null || (exactPin && identity !== exactPin)) {
      return false
    }
    if (identity && pins.revokedIdentities.has(identity)) {
      return false
    }
    if (
      current.canonicalPath &&
      (await hasConflictingCanonicalPin(current.canonicalPath, identity, pins))
    ) {
      return false
    }
  }
  return true
}
