import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import {
  capturePathExistence,
  type PathExistenceResult
} from '../../../shared/file-access/path-existence-batch'
import {
  isRuntimePathAbsolute,
  resolveRuntimePath
} from '../../../shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { errorMessage } from '../../../shared/errors/error-message'
import { isPathAbsentError } from '../../filesystem/local-file-io/filesystem-path-containment'
import { canonicalPathForArtifactComparison } from '../terminal/artifacts/artifact-integrity'
import { normalizeLeadingSlashDrivePath } from '../terminal/terminal-file-path'
import {
  guardRuntimeLinkedRead,
  requireRuntimeReadFileProvider,
  type RuntimeFileExplorerPath,
  type RuntimeLocalFileHost
} from './file-target'

const HOST_PATH_EXISTENCE_CONCURRENCY = 16
const NON_RETRYABLE_STAT_ERROR_CODES = new Set([
  'EACCES',
  'EPERM',
  'ELOOP',
  'ENAMETOOLONG',
  'EINVAL'
])

function isNonRetryableStatError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    NON_RETRYABLE_STAT_ERROR_CODES.has(error.code)
  )
}

function resolveHostExistencePath(
  pathText: string,
  worktreePath: string,
  wslDistro: string | null
): string | null {
  if (pathText.length === 0) {
    return null
  }
  const isTilde = pathText.startsWith('~/') || pathText.startsWith('~\\')
  if (isTilde) {
    // Never expand WSL home-relative paths using the Windows host's home.
    if (wslDistro) {
      return null
    }
    const suffix = pathText.slice(2)
    // Reject rooted, drive-qualified, or UNC suffixes so `~/` cannot bypass the SMB/UNC guard.
    if (/^[\\/]/.test(suffix) || isRuntimePathAbsolute(suffix)) {
      return null
    }
    const resolved = resolveRuntimePath(homedir(), suffix)
    return /^[\\/]{2}/.test(resolved) ? null : resolved
  }
  // Never stat network shares unprompted; doing so can send credentials over SMB.
  if (/^[\\/]{2}/.test(pathText)) {
    return null
  }
  const normalized = normalizeLeadingSlashDrivePath(pathText, worktreePath)
  if (!isRuntimePathAbsolute(normalized)) {
    return null
  }
  const resolved =
    wslDistro && normalized.startsWith('/') && !normalized.startsWith('//')
      ? toWindowsWslPath(normalized, wslDistro)
      : normalized
  // Reject foreign absolute-path syntax (e.g. Windows drive paths on POSIX) before native fs calls.
  return isAbsolute(resolved) ? resolved : null
}

export async function readHostFilePathsExistence(
  paths: readonly string[],
  options: { worktreePath: string; wslDistro: string | null; filesOnly: boolean }
): Promise<PathExistenceResult[]> {
  if (paths.length === 0) {
    return []
  }
  const results = Array.from<PathExistenceResult>({ length: paths.length })
  let nextIndex = 0

  const checkOne = async (pathText: string): Promise<PathExistenceResult> => {
    const resolvedPath = resolveHostExistencePath(pathText, options.worktreePath, options.wslDistro)
    if (!resolvedPath) {
      return { exists: false }
    }
    try {
      const stats = await guardRuntimeLinkedRead(resolvedPath, async () =>
        stat(await canonicalPathForArtifactComparison(resolvedPath))
      )
      const exists = options.filesOnly ? stats.isFile() : stats.isFile() || stats.isDirectory()
      return { exists }
    } catch (error) {
      if (isPathAbsentError(error) || isNonRetryableStatError(error)) {
        return { exists: false }
      }
      return { error: errorMessage(error) }
    }
  }

  const worker = async (): Promise<void> => {
    while (nextIndex < paths.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await checkOne(paths[index]!)
    }
  }

  const workerCount = Math.min(HOST_PATH_EXISTENCE_CONCURRENCY, paths.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

export async function readRuntimeFilePathExistence(
  targets: readonly RuntimeFileExplorerPath[],
  host: RuntimeLocalFileHost,
  options: { allowProjectFolderLinks?: boolean } = {}
): Promise<PathExistenceResult[]> {
  if (targets.length === 0) {
    return []
  }
  // Reuse shared ancestor authorization across a batch without caching per-file symlink targets.
  const ancestorAuthCache =
    options.allowProjectFolderLinks === true
      ? new Map<string, Promise<string | undefined>>()
      : undefined
  const provider = requireRuntimeReadFileProvider(targets[0], host, {
    ...options,
    ancestorAuthCache
  })
  if (provider.pathsExist) {
    return provider.pathsExist(targets.map((target) => target.path))
  }
  return Promise.all(
    targets.map((target) =>
      capturePathExistence(async () => {
        try {
          await provider.stat(target.path)
          return true
        } catch (error) {
          if (isPathAbsentError(error)) {
            return false
          }
          throw error
        }
      })
    )
  )
}
