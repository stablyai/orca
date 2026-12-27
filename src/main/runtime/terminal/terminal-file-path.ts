import {
  isPosixAbsolutePath,
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike,
  resolveRuntimePath
} from '../../../shared/file-access/cross-platform-path'
import {
  isPosixPathRoot,
  normalizeAbsolutePath,
  normalizeWindowsHostMsysCwd,
  parseWindowsDriveRelativePath,
  resolveWindowsDriveRelativePath
} from '../../../shared/file-links/file-link-path-normalization'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'

export function resolveTerminalAbsolutePath(args: {
  base: string
  expanded: string
  worktreePath: string
  connectionId?: string
  terminalFileUriHostname?: string | null
}): string | null {
  const expanded = normalizeTerminalFileUriAuthorityPath(
    args.expanded,
    args.connectionId,
    args.terminalFileUriHostname,
    args.worktreePath
  )
  const driveRelative = parseWindowsDriveRelativePath(expanded)
  if (driveRelative) {
    const normalizedBase = normalizeAbsolutePath(
      normalizeWindowsHostMsysCwd(args.base, args.worktreePath)
    )
    if (normalizedBase && !isPosixPathRoot(normalizedBase)) {
      return resolveWindowsDriveRelativePath(driveRelative, normalizedBase)
    }
  }
  const resolvedPath = normalizeLeadingSlashDrivePath(
    isRuntimePathAbsolute(expanded) ? expanded : resolveRuntimePath(args.base, expanded),
    args.worktreePath
  )
  // Why: only Windows hosts have UNC paths; on a POSIX host `//w/a.md` is `/w/a.md`.
  const absolutePath = isPosixAbsolutePath(args.worktreePath)
    ? resolvedPath.replace(/^\/{2,}/, '/')
    : resolvedPath
  if (args.connectionId) {
    return absolutePath
  }
  const wsl = parseWslPath(args.worktreePath)
  if (wsl && absolutePath.startsWith('/') && !absolutePath.startsWith('//')) {
    return toWindowsWslPath(absolutePath, wsl.distro)
  }
  return absolutePath
}

export function normalizeTerminalFileUriAuthorityPath(
  pathText: string,
  connectionId?: string,
  terminalFileUriHostname?: string | null,
  worktreePath?: string
): string {
  if (!pathText.startsWith('//')) {
    return pathText
  }
  const match = /^\/\/([^/\\]+)([/\\].*)$/.exec(pathText)
  if (!match) {
    return pathText
  }
  const host = match[1]!.toLowerCase()
  if (terminalFileUriHostname && host === terminalFileUriHostname.toLowerCase() && connectionId) {
    return normalizeLeadingSlashDrivePath(match[2]!, worktreePath)
  }
  if (isLoopbackFileUriHostname(host) && (connectionId || process.platform !== 'win32')) {
    return normalizeLeadingSlashDrivePath(match[2]!, worktreePath)
  }
  // Why: without a verified host match, stripping the file-URI authority could open a same-path artifact on the wrong machine.
  return pathText
}

export function isLoopbackFileUriHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
}

export function normalizeLeadingSlashDrivePath(pathText: string, worktreePath?: string): string {
  return worktreePath &&
    isWindowsAbsolutePathLike(worktreePath) &&
    /^\/[A-Za-z]:[\\/]/.test(pathText)
    ? pathText.slice(1)
    : pathText
}
