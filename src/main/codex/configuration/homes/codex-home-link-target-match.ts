import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { observe } from '../codex-path-observation'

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

type CanonicalDirectoryPath = string | null | 'indeterminate'

export type ResolvedDirectoryPair = {
  readonly left: CanonicalDirectoryPath
  readonly right: CanonicalDirectoryPath
}

function canonicalDirectoryPath(dirPath: string): CanonicalDirectoryPath {
  const resolved = observe(() => realpathSync(dirPath))
  if (resolved.kind === 'present') {
    return normalizeLinkTarget(resolved.value, null, process.platform)
  }
  return resolved.kind === 'absent' ? null : 'indeterminate'
}

export function resolveDirectoryPairSync(left: string, right: string): ResolvedDirectoryPair {
  const normalizedLeft = normalizeLinkTarget(left, null, process.platform)
  const normalizedRight = normalizeLinkTarget(right, null, process.platform)
  if (normalizedLeft === normalizedRight) {
    return { left: normalizedLeft, right: normalizedRight }
  }
  const leftReal = canonicalDirectoryPath(left)
  if (leftReal === 'indeterminate') {
    return { left: 'indeterminate', right: 'indeterminate' }
  }
  return { left: leftReal, right: canonicalDirectoryPath(right) }
}

export function isSameOrIndeterminateDirectoryPair(pair: ResolvedDirectoryPair): boolean {
  if (pair.left === 'indeterminate' || pair.right === 'indeterminate') {
    return true
  }
  return pair.left !== null && pair.left === pair.right
}

export function isSameOrIndeterminateDirectorySync(
  left: string,
  right: string,
  resolvedPair?: ResolvedDirectoryPair
): boolean {
  return isSameOrIndeterminateDirectoryPair(resolvedPair ?? resolveDirectoryPairSync(left, right))
}
