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
  /** Case- and NFC-folded index so case-insensitive aliases (e.g. `app` vs `App`) stay bound to the admitted inode. */
  folded: Map<string, Map<string, string | null>>
}

export function createPinnedDirectoryIdentities(): PinnedDirectoryIdentities {
  return { exact: new Map(), folded: new Map() }
}

export function normalizeSweepPath(targetPath: string): string {
  return getPathOps(targetPath).resolve(targetPath)
}

function foldSweepPath(normalizedPath: string): string {
  return normalizedPath.normalize('NFC').toLowerCase()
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
  let aliases = pins.folded.get(foldedKey)
  if (!aliases) {
    aliases = new Map()
    pins.folded.set(foldedKey, aliases)
  }
  aliases.set(key, next)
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
  for (const step of steps) {
    const identity = await readRealDirectoryIdentity(step.path)
    if (identity === null) {
      return false
    }
    if (step.identity && identity !== step.identity) {
      return false
    }
    if (!pins) {
      continue
    }
    const normalized = normalizeSweepPath(step.path)
    const aliases = pins.folded.get(foldSweepPath(normalized))
    if (!aliases) {
      continue
    }
    for (const [pinnedPath, pinnedIdentity] of aliases) {
      if (pinnedPath === normalized) {
        if (pinnedIdentity === null || (pinnedIdentity && identity !== pinnedIdentity)) {
          return false
        }
        continue
      }
      // On case-insensitive or NFC/NFD filesystems, another spelling can refer to the same directory.
      const aliasCurrent = await readRealDirectoryIdentity(pinnedPath)
      if (aliasCurrent === identity && (pinnedIdentity === null || identity !== pinnedIdentity)) {
        return false
      }
    }
  }
  return true
}
