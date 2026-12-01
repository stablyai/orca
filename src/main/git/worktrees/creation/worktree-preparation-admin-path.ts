import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'

export type PreparationAdminEventLeaf =
  | null
  | 'HEAD'
  | 'gitdir'
  | 'locked'
  | 'config.worktree'
  | 'index'
  | 'logs/HEAD'

function stripWindowsExtendedPathPrefix(pathValue: string): string {
  if (pathValue.startsWith('\\\\?\\UNC\\') || pathValue.startsWith('//?/UNC/')) {
    return `\\\\${pathValue.slice(8)}`
  }
  if (pathValue.startsWith('\\\\?\\') || pathValue.startsWith('//?/')) {
    return pathValue.slice(4)
  }
  return pathValue
}

export function normalizePreparationAdminPathKey(pathValue: string): string {
  const stripped = stripWindowsExtendedPathPrefix(pathValue)
  const normalized = isWindowsAbsolutePathLike(stripped)
    ? win32.normalize(stripped)
    : posix.normalize(stripped)
  const compared = normalizeRuntimePathForComparison(normalized)
  if (process.platform === 'darwin') {
    if (compared === '/private/tmp' || compared.startsWith('/private/tmp/')) {
      return compared.slice('/private'.length)
    }
    if (compared === '/private/var' || compared.startsWith('/private/var/')) {
      return compared.slice('/private'.length)
    }
  }
  return compared
}

export function normalizePreparationAdminEntryKey(entryName: string): string {
  return normalizeRuntimePathForComparison(entryName).toLowerCase()
}

export function parsePreparationAdminEntryFromGitDir(
  gitDir: string
): { commonDir: string; entryName: string } | null {
  const stripped = stripWindowsExtendedPathPrefix(gitDir)
  const paths = isWindowsAbsolutePathLike(stripped) ? win32 : posix
  const normalizedGitDir = paths.normalize(stripped)
  const worktreesDir = paths.dirname(normalizedGitDir)
  if (paths.basename(worktreesDir) !== 'worktrees') {
    return null
  }
  const entryName = paths.basename(normalizedGitDir)
  if (!entryName || entryName === '.' || entryName === '..') {
    return null
  }
  const commonDir = paths.dirname(worktreesDir)
  return !commonDir || commonDir === worktreesDir ? null : { commonDir, entryName }
}

export function parsePreparationAdminEntryFromLockPath(
  lockPath: string
): { commonDir: string; entryName: string } | null {
  const stripped = stripWindowsExtendedPathPrefix(lockPath)
  const paths = isWindowsAbsolutePathLike(stripped) ? win32 : posix
  return paths.basename(stripped) === 'locked'
    ? parsePreparationAdminEntryFromGitDir(paths.dirname(stripped))
    : null
}

export async function canonicalizePreparationCommonDirKey(commonDirPath: string): Promise<string> {
  const stripped = stripWindowsExtendedPathPrefix(commonDirPath)
  const resolved = await realpath(toHostFilesystemPath(stripped)).catch(() => stripped)
  return normalizePreparationAdminPathKey(resolved)
}

export function preparationAdminLeafForGitCommonParts(
  parts: string[]
): PreparationAdminEventLeaf | undefined {
  if (parts.length === 2) {
    return null
  }
  if (parts.length === 3) {
    if (
      parts[2] === 'HEAD' ||
      parts[2] === 'gitdir' ||
      parts[2] === 'locked' ||
      parts[2] === 'config.worktree' ||
      parts[2] === 'index'
    ) {
      return parts[2]
    }
    return undefined
  }
  return parts.length === 4 && parts[2] === 'logs' && parts[3] === 'HEAD' ? 'logs/HEAD' : undefined
}
