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
  /** Pinned entries grouped by parent directory identity (or normalized dirname) so OS-equivalent aliases match by inode. */
  byParent: Map<string, Map<string, string | null>>
}

export function createPinnedDirectoryIdentities(): PinnedDirectoryIdentities {
  return { exact: new Map(), byParent: new Map() }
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
    const stats = await lstatBigInt(toHostRemovalPath(targetPath))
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
  identity: string | undefined,
  parentIdentity?: string
): void {
  if (!identity) {
    return
  }
  const key = normalizeSweepPath(targetPath)
  const existing = pins.exact.get(key)
  const next = existing === undefined || existing === identity ? identity : null
  pins.exact.set(key, next)

  const parentKey = parentIdentity || getPathOps(key).dirname(key)
  let siblings = pins.byParent.get(parentKey)
  if (!siblings) {
    siblings = new Map()
    pins.byParent.set(parentKey, siblings)
  }
  siblings.set(key, next)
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
  const unpinnedSteps: { normalized: string; identity: string; parentKey: string }[] = []
  let previousIdentity = ''
  for (const step of steps) {
    const identity = await readRealDirectoryIdentity(step.path)
    if (identity === null) {
      return false
    }
    if (step.identity && identity !== step.identity) {
      return false
    }
    if (pins) {
      const normalized = normalizeSweepPath(step.path)
      const exactPin = pins.exact.get(normalized)
      if (exactPin === null || (exactPin && identity !== exactPin)) {
        return false
      }
      if (!step.identity && exactPin === undefined) {
        unpinnedSteps.push({
          normalized,
          identity,
          parentKey: previousIdentity || getPathOps(normalized).dirname(normalized)
        })
      }
    }
    previousIdentity = identity
  }
  if (!pins || unpinnedSteps.length === 0) {
    return true
  }
  for (const { identity, parentKey } of unpinnedSteps) {
    const siblings = pins.byParent.get(parentKey)
    if (!siblings) {
      continue
    }
    for (const [pinnedPath, pinnedIdentity] of siblings) {
      // Ask the filesystem whether a sibling pinned spelling aliases this exact directory (handles Unicode case, NFD/NFC, 8.3).
      const aliasCurrent = await readRealDirectoryIdentity(pinnedPath)
      if (aliasCurrent === identity && (pinnedIdentity === null || identity !== pinnedIdentity)) {
        return false
      }
    }
  }
  return true
}
