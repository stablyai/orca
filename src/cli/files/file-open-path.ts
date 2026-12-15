import { statSync } from 'node:fs'
import { basename, dirname, join, posix, sep } from 'node:path'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike,
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../shared/file-access/cross-platform-path'
import { isWslUncPath, parseWslUncPath, toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { resolveRealPathSync } from '../../shared/file-access/real-path-sync'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getCallerExecutionHostId } from '../workspace-selection/caller-host-worktree-selection'
import { isOnCallerFilesystem } from '../workspace-selection/caller-cwd-containment'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

// Only UNC roots need Linux-path translation; backslash filenames have no equivalent Windows spelling.
export function toWorktreeRootPathFlavor(rootPath: string, cwd: string, path: string): string {
  // Bridge distro wins on Windows. Off Windows, WSL_DISTRO_NAME or a UNC cwd still names it.
  const distro =
    getWslCallerDistro(cwd) || process.env.WSL_DISTRO_NAME || parseWslUncPath(cwd)?.distro
  if (
    !distro ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    !isWslUncPath(rootPath)
  ) {
    return path
  }
  return toWindowsWslPath(path, distro)
}

// POSIX filenames can contain literal backslashes, including when the CLI runs on Windows.
export function normalizeFileOpenPath(rootPath: string, path: string, local = false): string {
  if (
    isWindowsAbsolutePathLike(path) ||
    (!path.startsWith('/') && isWindowsAbsolutePathLike(rootPath))
  ) {
    return resolveRuntimePath(rootPath, path)
  }
  if (local && process.platform !== 'win32' && path.includes('..')) {
    // POSIX follows symlinks before the next .., even when the requested file does not exist yet.
    const raw = path.startsWith('/') ? path : `${rootPath}/${path}`
    const prefix = /^.*\/\.\.(?=\/|$)/s.exec(raw)?.[0]
    if (prefix) {
      try {
        // Darwin realpath collapses `file/..` even though traversal through a regular file fails.
        statSync(prefix)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw new RuntimeClientError(
            'invalid_argument',
            'Cannot traverse a parent directory in that file path.'
          )
        }
      }
      const physical = resolveRealPathSync(prefix)
      if (physical) {
        return posix.join(physical, raw.slice(prefix.length))
      }
    }
  }
  return posix.resolve(rootPath, path)
}

function worktreeRootTargetError(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    'The selected worktree root is a directory, not a file-open target.'
  )
}

export function realPathForComparison(path: string): string | null {
  const existing = resolveRealPathSync(path)
  if (existing) {
    return existing
  }
  const realParent = resolveRealPathSync(dirname(path))
  if (!realParent) {
    return null
  }
  const name = basename(path)
  if (!name || name === '.' || name === '..') {
    return realParent
  }
  return join(realParent, name)
}

function relativePathInsideRealRoot(root: string, path: string): string | null {
  const realRoot = resolveRealPathSync(root)
  if (!realRoot) {
    return null
  }
  const direct = relativePathInsideRoot(realRoot, path)
  if (direct !== null) {
    return direct
  }
  const realFile = realPathForComparison(path)
  return realFile === null ? null : relativePathInsideRoot(realRoot, realFile)
}

// `./`, `../` and `.\` (PowerShell completion) are cwd-relative; the runtime rejects `.` and `..` segments.
const CWD_RELATIVE_PREFIX = /^\.\.?(?:[\\/]|$)/

export async function resolveFilePath(
  ctx: HandlerContext,
  worktree: string,
  typedPath: string
): Promise<string> {
  const cwdRelative = CWD_RELATIVE_PREFIX.test(typedPath)
  // A paired client's cwd cannot locate server files. Its ./ paths are relative to the selected root.
  const path = cwdRelative
    ? ctx.client.isRemote
      ? typedPath.replace(/^(?:\.[\\/]+)+/, '')
      : `${ctx.cwd}${ctx.cwd.endsWith(sep) ? '' : sep}${typedPath}`
    : typedPath
  if (path === '' || path === '.') {
    throw worktreeRootTargetError()
  }
  const absolute = isRuntimePathAbsolute(path)
  if (!absolute && !/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(path)) {
    return path
  }
  const result = await ctx.client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree
  })

  const local =
    !ctx.client.isRemote &&
    getCallerExecutionHostId() === LOCAL_EXECUTION_HOST_ID &&
    isOnCallerFilesystem(result.result.worktree)
  const storedRoot = result.result.worktree.taskFolderRoot ?? result.result.worktree.path
  const rootPath = normalizeFileOpenPath(storedRoot, storedRoot, local)
  const candidate = normalizeFileOpenPath(
    rootPath,
    toWorktreeRootPathFlavor(rootPath, ctx.cwd, path),
    local
  )
  const relativePath =
    relativePathInsideRoot(rootPath, candidate) ??
    (local ? relativePathInsideRealRoot(rootPath, candidate) : null)
  if (relativePath === '') {
    throw worktreeRootTargetError()
  }
  // A leading ../ resolves from cwd but must stay in the selected worktree.
  if (relativePath === null && (!absolute || /^\.\.(?:[\\/]|$)/.test(typedPath))) {
    throw new RuntimeClientError(
      'invalid_argument',
      `That relative path is outside the selected worktree (${rootPath}).`,
      {
        nextSteps: ['Pass a file under that root or select its worktree with --worktree.']
      }
    )
  }
  return relativePath ?? candidate
}
