import { lstatBigInt } from '../../filesystem/asar-transparent-fs'
import { toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { getPathOps } from './worktree-removal-home-guard'

export type VerifiedDirectoryStep = {
  path: string
  /** `dev:ino` observed when this directory was admitted. */
  identity?: string
}

export type WorktreeTrashSweepRoot = {
  path: string
  /** Real-directory chain from the admitted base root down to `path` with `dev:ino` captured at collection time. */
  verifiedChain: readonly VerifiedDirectoryStep[]
}

export type WorktreeTrashSweepRootInput = string | WorktreeTrashSweepRoot

export type PinnedDirectoryIdentities = {
  exact: Map<string, string | null>
}

export function createPinnedDirectoryIdentities(): PinnedDirectoryIdentities {
  return { exact: new Map() }
}

export function normalizeSweepPath(targetPath: string): string {
  return getPathOps(targetPath).resolve(targetPath)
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
    pinned.push(identity ? { path: step.path, identity } : { path: step.path })
  }
  return pinned
}

/** Re-verify every directory component from the admitted root down to the target right before touching it. */
export async function verifyDirectoryChain(
  steps: readonly VerifiedDirectoryStep[],
  pins?: PinnedDirectoryIdentities
): Promise<boolean> {
  if (steps.length === 0) {
    return false
  }
  const verifiedSteps: { normalized: string; identity: string }[] = []
  for (const step of steps) {
    const identity = await readRealDirectoryIdentity(step.path)
    if (identity === null) {
      return false
    }
    if (step.identity && identity !== step.identity) {
      return false
    }
    const normalized = normalizeSweepPath(step.path)
    if (pins) {
      const exactPin = pins.exact.get(normalized)
      if (exactPin === null || (exactPin && identity !== exactPin)) {
        return false
      }
    }
    verifiedSteps.push({ normalized, identity })
  }
  if (!pins || pins.exact.size === 0) {
    return true
  }
  // Check every pinned path against all verified steps so OS aliases (ASCII/Unicode case, NFD/NFC, overlapping roots, conflicting alias pins) match by inode.
  for (const [pinnedPath, pinnedIdentity] of pins.exact) {
    let aliasCurrent: string | null | undefined
    for (const { normalized, identity } of verifiedSteps) {
      if (pinnedPath === normalized) {
        continue
      }
      if (aliasCurrent === undefined) {
        aliasCurrent = await readRealDirectoryIdentity(pinnedPath)
      }
      if (aliasCurrent === identity && (pinnedIdentity === null || identity !== pinnedIdentity)) {
        return false
      }
    }
  }
  return true
}
