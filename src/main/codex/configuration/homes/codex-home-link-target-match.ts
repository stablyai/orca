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

function canonicalDirectoryPath(dirPath: string): string | null | 'indeterminate' {
  const resolved = observe(() => realpathSync(dirPath))
  if (resolved.kind === 'present') {
    return normalizeLinkTarget(resolved.value, null, process.platform)
  }
  return resolved.kind === 'absent' ? null : 'indeterminate'
}

export function isSameOrIndeterminateDirectorySync(left: string, right: string): boolean {
  if (
    normalizeLinkTarget(left, null, process.platform) ===
    normalizeLinkTarget(right, null, process.platform)
  ) {
    return true
  }
  const leftReal = canonicalDirectoryPath(left)
  const rightReal = canonicalDirectoryPath(right)
  if (leftReal === 'indeterminate' || rightReal === 'indeterminate') {
    return true
  }
  return leftReal !== null && leftReal === rightReal
}
