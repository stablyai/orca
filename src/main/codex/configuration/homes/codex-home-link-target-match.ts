import { realpath as realpathCallback } from 'node:fs'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

// Use Node's JS realpath: native realpath fails on some Windows volumes (RAM disks, subst/network drives).
const realpath = promisify(realpathCallback)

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
    const resolved = await realpath(dirPath)
    return { kind: 'present', path: normalizeLinkTarget(resolved, null, process.platform) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent' } : { kind: 'indeterminate' }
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

export function isSameOrIndeterminateDirectoryPair(pair: ResolvedDirectoryPair): boolean {
  if (pair.left.kind === 'indeterminate' || pair.right.kind === 'indeterminate') {
    return true
  }
  return (
    pair.left.kind === 'present' &&
    pair.right.kind === 'present' &&
    pair.left.path === pair.right.path
  )
}

export async function isSameOrIndeterminateDirectory(
  left: string,
  right: string,
  resolvedPair?: ResolvedDirectoryPair
): Promise<boolean> {
  return isSameOrIndeterminateDirectoryPair(
    resolvedPair ?? (await resolveDirectoryPair(left, right))
  )
}
