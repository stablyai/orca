import { posix, resolve as resolvePath } from 'node:path'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike,
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../shared/file-access/cross-platform-path'
import { isWslUncPath, parseWslUncPath, toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { resolveRealPathSync } from '../../shared/file-access/real-path-sync'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getCallerExecutionHostId } from '../workspace-selection/caller-host-worktree-selection'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

// Only UNC roots need Linux-path translation; backslash filenames have no equivalent Windows spelling.
export function toWorktreeRootPathFlavor(rootPath: string, cwd: string, path: string): string {
  // Interop may omit WSL_DISTRO_NAME; the launcher's UNC cwd also identifies the caller's distro.
  const distro = process.env.WSL_DISTRO_NAME || parseWslUncPath(cwd)?.distro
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
export function normalizeFileOpenPath(rootPath: string, path: string): string {
  if (
    isWindowsAbsolutePathLike(path) ||
    (!path.startsWith('/') && isWindowsAbsolutePathLike(rootPath))
  ) {
    return resolveRuntimePath(rootPath, path)
  }
  return posix.resolve(rootPath, path)
}

function worktreeRootTargetError(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    'The selected worktree root is a directory, not a file-open target.'
  )
}

// cwd may be the physical spelling while a registered root keeps a symlinked one.
function relativePathInsideRealRoot(
  rootPath: string,
  cwd: string,
  typedPath: string
): string | null {
  // An SSH caller's cwd names a directory on its own host, not this filesystem.
  if (getCallerExecutionHostId() !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const realRoot = resolveRealPathSync(rootPath)
  const realCwd = resolveRealPathSync(cwd)
  return realRoot && realCwd
    ? relativePathInsideRoot(realRoot, resolvePath(realCwd, typedPath))
    : null
}

// `./` and `.\` (PowerShell completion) are cwd-relative; the runtime rejects `.` segments.
const CWD_RELATIVE_PREFIX = /^\.(?:[\\/]|$)/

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
      : resolvePath(ctx.cwd, typedPath)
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

  const storedRoot = result.result.worktree.path
  const rootPath = normalizeFileOpenPath(storedRoot, storedRoot)
  const candidate = normalizeFileOpenPath(
    rootPath,
    toWorktreeRootPathFlavor(rootPath, ctx.cwd, path)
  )
  const relativePath =
    relativePathInsideRoot(rootPath, candidate) ??
    (cwdRelative && !ctx.client.isRemote
      ? relativePathInsideRealRoot(rootPath, ctx.cwd, typedPath)
      : null)
  if (relativePath === '') {
    throw worktreeRootTargetError()
  }
  if (relativePath === null && !absolute) {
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
