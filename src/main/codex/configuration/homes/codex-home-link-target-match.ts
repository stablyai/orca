import { realpath as realpathCallback } from 'node:fs'
import { lstat, realpath as nativeRealpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, relative, win32 } from 'node:path'
import { promisify } from 'node:util'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

// Fallback for Windows volumes (RAM disks, subst/network drives) where native realpath fails.
const jsRealpath = promisify(realpathCallback)

function normalizeLinkTarget(
  target: string,
  linkPath: string | null,
  platform: NodeJS.Platform
): string {
  const pathMod = platform === 'win32' ? win32 : posix
  const clean =
    platform === 'win32'
      ? target.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
      : target
  const resolved = linkPath
    ? pathMod.resolve(pathMod.dirname(linkPath), clean)
    : pathMod.resolve(clean)
  const trimmed = resolved.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

export function linkTargetsMatch(
  actualTarget: string,
  expectedTarget: string,
  linkPath: string
): boolean {
  return (
    normalizeLinkTarget(actualTarget, linkPath, process.platform) ===
    normalizeLinkTarget(expectedTarget, null, process.platform)
  )
}

type CanonicalDirectoryPath =
  | { readonly kind: 'present'; readonly path: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'indeterminate' }

export type ResolvedDirectoryPair = {
  readonly left: CanonicalDirectoryPath
  readonly right: CanonicalDirectoryPath
}

async function canonicalDirectoryPath(dirPath: string): Promise<CanonicalDirectoryPath> {
  try {
    const resolved = await nativeRealpath(dirPath)
    return { kind: 'present', path: normalizeLinkTarget(resolved, null, process.platform) }
  } catch (nativeError) {
    if (isDefinitiveAbsence(nativeError)) {
      return { kind: 'absent' }
    }
    try {
      const resolved = await jsRealpath(dirPath)
      return { kind: 'present', path: normalizeLinkTarget(resolved, null, process.platform) }
    } catch (fallbackError) {
      return isDefinitiveAbsence(fallbackError) ? { kind: 'absent' } : { kind: 'indeterminate' }
    }
  }
}

export async function resolveDirectoryPair(
  left: string,
  right: string
): Promise<ResolvedDirectoryPair> {
  const normalizedLeft = normalizeLinkTarget(left, null, process.platform)
  const normalizedRight = normalizeLinkTarget(right, null, process.platform)
  if (normalizedLeft === normalizedRight) {
    return {
      left: { kind: 'present', path: normalizedLeft },
      right: { kind: 'present', path: normalizedRight }
    }
  }
  const leftReal = await canonicalDirectoryPath(left)
  if (leftReal.kind === 'indeterminate') {
    return { left: leftReal, right: leftReal }
  }
  return { left: leftReal, right: await canonicalDirectoryPath(right) }
}

function isSameOrSubpath(candidate: string, root: string, platform: NodeJS.Platform): boolean {
  if (candidate === root) {
    return true
  }
  const sep = platform === 'win32' ? '\\' : '/'
  return candidate.startsWith(`${root}${sep}`)
}

export function isTargetInsideOrSameAsSourcePair(pair: ResolvedDirectoryPair): boolean {
  if (pair.left.kind === 'indeterminate' || pair.right.kind === 'indeterminate') {
    return true
  }
  return (
    pair.left.kind === 'present' &&
    pair.right.kind === 'present' &&
    isSameOrSubpath(pair.right.path, pair.left.path, process.platform)
  )
}

function targetSlotOverlapsSourceHome(
  pair: ResolvedDirectoryPair,
  managedHomePath: string,
  entryName: string
): boolean {
  if (pair.left.kind === 'indeterminate' || pair.right.kind === 'indeterminate') {
    return true
  }
  if (pair.left.kind !== 'present') {
    return false
  }
  const platform = process.platform
  const pathMod = platform === 'win32' ? win32 : posix
  const managedBase =
    pair.right.kind === 'present'
      ? pair.right.path
      : normalizeLinkTarget(managedHomePath, null, platform)
  const slotPath = normalizeLinkTarget(pathMod.join(managedBase, entryName), null, platform)
  return (
    isSameOrSubpath(slotPath, pair.left.path, platform) ||
    isSameOrSubpath(pair.left.path, slotPath, platform)
  )
}

// Refuse nested slots whose managed parent is a symlink so removals cannot reach outside managedHomePath.
async function hasSafeManagedParent(managedHomePath: string, entryName: string): Promise<boolean> {
  const relativeParent = relative(managedHomePath, dirname(join(managedHomePath, entryName)))
  if (!relativeParent) {
    return true
  }
  if (isAbsolute(relativeParent)) {
    return false
  }
  let current = managedHomePath
  for (const segment of relativeParent.split(/[\\/]+/)) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      return false
    }
    current = join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        return false
      }
    } catch (error) {
      return isDefinitiveAbsence(error)
    }
  }
  return true
}

export async function canMutateManagedResourceSlot(
  pair: ResolvedDirectoryPair,
  managedHomePath: string,
  entryName: string
): Promise<boolean> {
  if (
    isTargetInsideOrSameAsSourcePair(pair) ||
    targetSlotOverlapsSourceHome(pair, managedHomePath, entryName)
  ) {
    return false
  }
  return hasSafeManagedParent(managedHomePath, entryName)
}
