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

/** Re-verify every directory component from the admitted root down to the target right before touching it. */
export async function verifyDirectoryChain(
  steps: readonly VerifiedDirectoryStep[]
): Promise<boolean> {
  if (steps.length === 0) {
    return false
  }
  for (const step of steps) {
    const identity = await readRealDirectoryIdentity(step.path)
    if (identity === null) {
      return false
    }
    if (step.identity && identity !== step.identity) {
      return false
    }
  }
  return true
}

export function recordPinnedIdentity(
  pinnedIdentities: Map<string, string | null>,
  targetPath: string,
  identity: string | undefined
): void {
  if (!identity) {
    return
  }
  const key = normalizeSweepPath(targetPath)
  const existing = pinnedIdentities.get(key)
  if (existing === undefined) {
    pinnedIdentities.set(key, identity)
  } else if (existing !== identity) {
    // Conflicting observations for the same path mean it already changed; fail closed.
    pinnedIdentities.set(key, null)
  }
}

export function applyPinnedIdentities(
  steps: readonly VerifiedDirectoryStep[],
  pinnedIdentities: ReadonlyMap<string, string | null>
): VerifiedDirectoryStep[] | null {
  const pinned: VerifiedDirectoryStep[] = []
  for (const step of steps) {
    const known = pinnedIdentities.get(normalizeSweepPath(step.path))
    if (known === null) {
      return null
    }
    const identity = step.identity ?? known
    pinned.push(identity ? { path: step.path, identity } : { path: step.path })
  }
  return pinned
}
