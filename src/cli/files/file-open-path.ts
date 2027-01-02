import { basename, dirname, resolve as resolvePath } from 'node:path'
import {
  collapseRuntimePathSlashes,
  isRuntimePathAbsolute,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import { isWslUncPath, toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { resolveRealPathSync } from '../../shared/file-access/real-path-sync'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import type { RuntimeTerminalPathResolution } from '#shared/terminal/runtime-terminal-file-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isOnCallerFilesystem } from '../workspace-selection/caller-cwd-containment'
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

// Outermost prefix first, so symlinks inside the worktree and deleted diff targets keep their own path.
function relativePathViaRealPrefix(realRoot: string, path: string): string | null {
  const parent = dirname(path)
  const parentInsideRoot = parent === path ? null : relativePathViaRealPrefix(realRoot, parent)
  if (parentInsideRoot !== null) {
    return parentInsideRoot ? `${parentInsideRoot}/${basename(path)}` : basename(path)
  }
  const realPath = resolveRealPathSync(path)
  return realPath && relativePathInsideRoot(realRoot, realPath)
}

// The registered root and the given path may spell the same directory through different symlinks.
function relativePathInsideRealRoot(rootPath: string, path: string): string | null {
  // Opening a WSL root would start its distro; a path outside every distro compares without it.
  const realRoot =
    isWslUncPath(rootPath) && !isWslUncPath(path) ? rootPath : resolveRealPathSync(rootPath)
  return realRoot === null
    ? null
    : (relativePathInsideRoot(realRoot, path) ?? relativePathViaRealPrefix(realRoot, path))
}

// `./`, `../` and `.\` (PowerShell completion) are cwd-relative; the runtime rejects `.` and `..` segments.
const CWD_RELATIVE_PREFIX = /^\.\.?(?:[\\/]|$)/

/** Worktree-relative paths use `/`; only a Windows shell types `\` as a separator, elsewhere it is a filename character. */
function withForwardSlashes(relativePath: string, cwd: string): string {
  const forward =
    process.platform === 'win32' && !getWslCallerDistro(cwd)
      ? relativePath.replaceAll('\\', '/')
      : relativePath
  // Why: `$DIR/file` with DIR ending in `/` gives `src//file`; the runtime rejects the empty segment.
  return collapseRuntimePathSlashes(forward)
}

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
    return withForwardSlashes(relativePath, ctx.cwd)
  }
  const path = cwdRelative ? resolvePath(ctx.cwd, typedPath) : typedPath
  if (!isRuntimePathAbsolute(path)) {
    return withForwardSlashes(path, ctx.cwd)
  }
  if (isFloatingWorkspaceSelector(worktree)) {
    // worktree.show has no row for it; the host resolves the path against its configured folder.
    const { result } = await ctx.client.call<RuntimeTerminalPathResolution>(
      'files.resolveTerminalPath',
      { worktree, pathText: path, existenceOnly: true }
    )
    let relativePath = result.relativePath
    if (relativePath === null && cwdRelative) {
      const root = await ctx.client.call<RuntimeTerminalPathResolution>(
        'files.resolveTerminalPath',
        { worktree, pathText: '.', existenceOnly: true }
      )
      relativePath = root.result.absolutePath
        ? relativePathInsideRealRoot(root.result.absolutePath, ctx.cwd, typedPath)
        : null
    }
    if (relativePath === '') {
      throw worktreeRootTargetError()
    }
    return relativePath ?? path
  }
  // Relativize only paths inside the worktree; leave others for the runtime guard.
  const result = await ctx.client.call('worktree.show', {
    worktree
  })

  const shown = result.result.worktree
  const rootPath = shown.taskFolderRoot ?? shown.path
  const candidatePath = toWorktreeRootPathFlavor(rootPath, ctx.cwd, path)
  let relativePath = relativePathInsideRoot(rootPath, candidatePath)
  // Another host's paths never resolve on this filesystem.
  if (
    relativePath === null &&
    !ctx.client.isRemote &&
    getCallerExecutionHostId() === LOCAL_EXECUTION_HOST_ID &&
    isOnCallerFilesystem({ hostId: shown.identity?.executionHostId ?? shown.hostId })
  ) {
    // `../` starts from the physical cwd; the lexical path could cross an unrelated symlink.
    const physicalPath = cwdRelative
      ? resolvePath(resolveRealPathSync(ctx.cwd) ?? ctx.cwd, typedPath)
      : candidatePath
    relativePath = relativePathInsideRealRoot(rootPath, physicalPath)
  }
  if (relativePath === '') {
    throw worktreeRootTargetError()
  }
  return relativePath ?? path
}
