import { dirname, resolve as resolvePath } from 'node:path'
import {
  isRuntimePathAbsolute,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import { isWslUncPath, toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { resolveRealPathSync } from '../../shared/file-access/real-path-sync'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getCallerExecutionHostId } from '../workspace-selection/caller-host-worktree-selection'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

// Only UNC roots need Linux-path translation; backslash filenames have no equivalent Windows spelling.
function toWorktreeRootPathFlavor(rootPath: string, cwd: string, path: string): string {
  // The bridge keeps the caller's distro when /mnt/c makes cwd a drive path; interop may set WSL_DISTRO_NAME.
  const distro = getWslCallerDistro(cwd) || process.env.WSL_DISTRO_NAME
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

function worktreeRootTargetError(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    'The selected worktree root is a directory, not a file-open target.'
  )
}

function isWorktreeOnCallerFilesystem(
  ctx: HandlerContext,
  worktree: { hostId?: string | null; identity?: { executionHostId?: string } }
): boolean {
  // Remote servers, SSH relays, and SSH/remote worktrees name paths on another host's filesystem.
  if (ctx.client.isRemote || getCallerExecutionHostId() !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const hostId = worktree.identity?.executionHostId ?? worktree.hostId
  return !hostId || hostId === LOCAL_EXECUTION_HOST_ID
}

// Walk outermost prefixes first so symlinked roots match without dereferencing in-worktree symlinks or failing on deleted diff targets.
function relativePathViaRealPrefix(realRoot: string, candidatePath: string): string | null {
  const direct = relativePathInsideRoot(realRoot, candidatePath)
  if (direct !== null) {
    return direct
  }
  const prefixes: string[] = []
  let current = candidatePath
  while (true) {
    prefixes.push(current)
    const parent = dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  for (const prefix of prefixes.toReversed()) {
    const realPrefix = resolveRealPathSync(prefix)
    const prefixInsideRealRoot = realPrefix ? relativePathInsideRoot(realRoot, realPrefix) : null
    if (prefixInsideRealRoot !== null) {
      const tail = relativePathInsideRoot(prefix, candidatePath)
      if (tail === null) {
        return null
      }
      if (!prefixInsideRealRoot) {
        return tail
      }
      return tail ? `${prefixInsideRealRoot}/${tail}` : prefixInsideRealRoot
    }
  }
  return null
}

// Root, cwd, or an absolute argument may cross a symlink while the other keeps the physical spelling.
function relativePathInsideRealRoot(
  rootPath: string,
  candidatePath: string,
  cwd: string,
  typedPath: string,
  cwdRelative: boolean
): string | null {
  const realRoot = resolveRealPathSync(rootPath)
  if (!realRoot) {
    return null
  }
  const viaPrefix = relativePathViaRealPrefix(realRoot, candidatePath)
  if (viaPrefix !== null) {
    return viaPrefix
  }
  if (!cwdRelative) {
    return null
  }
  // A cwd reached through an external symlink to a subdirectory needs realCwd before applying `../`.
  const realCwd = resolveRealPathSync(cwd)
  return realCwd ? relativePathInsideRoot(realRoot, resolvePath(realCwd, typedPath)) : null
}

// `./`, `../` and `.\` (PowerShell completion) are cwd-relative; the runtime rejects `.` and `..` segments.
const CWD_RELATIVE_PREFIX = /^\.\.?(?:[\\/]|$)/

export async function resolveFilePath(
  ctx: HandlerContext,
  worktree: string,
  typedPath: string
): Promise<string> {
  const cwdRelative = CWD_RELATIVE_PREFIX.test(typedPath)
  if (cwdRelative && ctx.client.isRemote) {
    // The client cwd can't locate server files, so anchor remote paths at the worktree root.
    const relativePath = typedPath.replace(/^(?:\.[\\/]+)+/, '')
    if (relativePath === '' || relativePath === '.') {
      throw worktreeRootTargetError()
    }
    return relativePath
  }
  const path = cwdRelative ? resolvePath(ctx.cwd, typedPath) : typedPath
  if (!isRuntimePathAbsolute(path)) {
    return path
  }
  // Relativize only paths inside the worktree; leave others for the runtime guard.
  const result = await ctx.client.call('worktree.show', {
    worktree
  })

  const shown = result.result.worktree
  const rootPath = shown.taskFolderRoot ?? shown.path
  const candidatePath = toWorktreeRootPathFlavor(rootPath, ctx.cwd, path)
  const relativePath =
    relativePathInsideRoot(rootPath, candidatePath) ??
    (isWorktreeOnCallerFilesystem(ctx, shown)
      ? relativePathInsideRealRoot(rootPath, candidatePath, ctx.cwd, typedPath, cwdRelative)
      : null)
  if (relativePath === '') {
    throw worktreeRootTargetError()
  }
  return relativePath ?? path
}
