import { resolve } from 'node:path'
import { lstatBigInt, realpath } from '../../filesystem/asar-transparent-fs'
import { toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'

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
  /** OS-canonical paths indexed by symmetric NFC+case fold for O(1) alias lookup (case, Unicode, `\\?\`). */
  byCanonicalFold: Map<string, Map<string, string | null>>
  /** Current inodes observed at pinned paths whose identity changed or conflicted; O(1) alias rejection. */
  revokedIdentities: Set<string>
}

export function createPinnedDirectoryIdentities(): PinnedDirectoryIdentities {
  return {
    exact: new Map(),
    byCanonicalFold: new Map(),
    revokedIdentities: new Set()
  }
}

export function normalizeSweepPath(targetPath: string): string {
  // Native host resolve preserves POSIX `//...` paths on macOS/Linux and Win32 `\...` drive-root-relative paths on Windows while stripping trailing slashes.
  return resolve(targetPath)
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

async function hasConflictingCanonicalAlias(
  normalizedCanonical: string,
  identity: string,
  pins: PinnedDirectoryIdentities
): Promise<boolean> {
  const bucket = pins.byCanonicalFold.get(foldCanonicalPath(normalizedCanonical))
  if (!bucket || bucket.size !== 1) {
    // On case-insensitive volumes, at most one on-disk spelling exists per folded key (multi-pin alias conflicts are already in revokedIdentities).
    return false
  }
  const firstEntry = bucket.entries().next().value
  if (!firstEntry) {
    return false
  }
  const [pinnedCanonical, pinnedIdentity] = firstEntry
  if (pinnedCanonical === normalizedCanonical) {
    return false
  }
  const aliasCurrent = await readRealDirectoryIdentity(pinnedCanonical)
  return aliasCurrent === identity && (pinnedIdentity === null || identity !== pinnedIdentity)
}

/** Re-verify every directory component from the admitted root down to the target, returning the chain with observed `dev:ino` bound for retry safety. */
export async function verifyDirectoryChain(
  steps: readonly VerifiedDirectoryStep[],
  pins?: PinnedDirectoryIdentities
): Promise<VerifiedDirectoryStep[] | null> {
  if (steps.length === 0) {
    return null
  }
  const bound: VerifiedDirectoryStep[] = []
  const unpinnedCanonicalChecks: { normalizedCanonical: string; identity: string }[] = []
  for (const step of steps) {
    const current = await readVerifiedDirectoryStep(step.path)
    if (!current) {
      return null
    }
    const identity = current.identity ?? ''
    const rejectIdentity = (): null => {
      if (pins && identity) {
        pins.revokedIdentities.add(identity)
      }
      return null
    }
    if (step.identity && identity !== step.identity) {
      return rejectIdentity()
    }
    if (pins) {
      const exactPin = pins.exact.get(current.path)
      if (exactPin === null || (exactPin && identity !== exactPin)) {
        return rejectIdentity()
      }
      if (identity && pins.revokedIdentities.has(identity)) {
        return null
      }
      if (current.canonicalPath) {
        const normalizedCanonical = normalizeSweepPath(current.canonicalPath)
        const bucket = pins.byCanonicalFold.get(foldCanonicalPath(normalizedCanonical))
        const exactCanonical = bucket?.get(normalizedCanonical)
        if (exactCanonical !== undefined) {
          if (exactCanonical === null || (exactCanonical && identity !== exactCanonical)) {
            return rejectIdentity()
          }
        } else {
          unpinnedCanonicalChecks.push({ normalizedCanonical, identity })
        }
      }
    }
    bound.push({
      path: step.path,
      ...(identity ? { identity } : {}),
      ...(current.canonicalPath ? { canonicalPath: current.canonicalPath } : {})
    })
  }
  // Defer O(1) alias fallback probes until every step in the chain exists, avoiding extra stats when `.orca-worktree-trash` is absent.
  if (pins && unpinnedCanonicalChecks.length > 0) {
    for (const { normalizedCanonical, identity } of unpinnedCanonicalChecks) {
      if (await hasConflictingCanonicalAlias(normalizedCanonical, identity, pins)) {
        return null
      }
    }
  }
  return bound
}
