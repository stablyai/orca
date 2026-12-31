import { lstat, readlink, realpath, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForLocalPlatform
} from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'

const MAX_SYMLINK_HOPS = 32
const EXTENDED_UNC_RE = /^(?:\\\\|\/\/)\?[\\/]UNC[\\/]([^\\/]+)[\\/]([^\\/]+)(?:[\\/]([\s\S]*))?$/i
const EXTENDED_DRIVE_RE = /^(?:\\\\|\/\/)\?[\\/]([A-Za-z]:[\\/][\s\S]*)$/
const WINDOWS_DRIVE_ROOT_RE = /^([A-Za-z]:)[\\/]([\s\S]*)$/
const WINDOWS_UNC_ROOT_RE = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/]([\s\S]*))?$/

export type RemoteMappedFsOps = {
  lstat: (filePath: string) => Promise<{ isSymbolicLink(): boolean }>
  readlink: (filePath: string) => Promise<string>
  realpath: (filePath: string) => Promise<string>
  stat: (filePath: string) => Promise<{ isDirectory(): boolean }>
}

export const DEFAULT_REMOTE_MAPPED_FS_OPS: RemoteMappedFsOps = {
  lstat: (filePath) => lstat(filePath),
  readlink: (filePath) => readlink(filePath),
  realpath: (filePath) => realpath(filePath),
  stat: (filePath) => stat(filePath)
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

export function isNotFoundErrno(error: unknown): boolean {
  const code = getErrnoCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function isRealpathContainedInPrefix(
  realLocalPrefix: string,
  realTarget: string,
  platform: NodeJS.Platform
): boolean {
  const normPrefix = normalizeRuntimePathForLocalPlatform(realLocalPrefix, platform)
  const normTarget = normalizeRuntimePathForLocalPlatform(realTarget, platform)
  if (normTarget === normPrefix) {
    return true
  }
  if (normPrefix.endsWith('/')) {
    return normTarget.startsWith(normPrefix)
  }
  return normTarget.startsWith(`${normPrefix}/`)
}

type WalkablePath = {
  windows: boolean
  root: string
  segments: string[]
}

export function isWindowsDevicePathForPlatform(
  filePath: string,
  platform: NodeJS.Platform
): boolean {
  if (platform !== 'win32') {
    return false
  }
  return /^\\\\[?.]\\/.test(filePath.replace(/\//g, '\\'))
}

function isWindowsNetworkShareForPlatform(filePath: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32' || isWindowsDevicePathForPlatform(filePath, platform)) {
    return false
  }
  const normalized = filePath.replace(/\//g, '\\')
  return normalized.startsWith('\\\\') && parseWslUncPath(normalized) === null
}

function unwrapExtendedWindowsPath(
  rawPath: string,
  platform: NodeJS.Platform
): { path: string; blockedDevice: boolean } {
  const uncMatch = EXTENDED_UNC_RE.exec(rawPath)
  if (uncMatch) {
    const rest = uncMatch[3] ? `\\${uncMatch[3].replace(/\//g, '\\')}` : ''
    return { path: `\\\\${uncMatch[1]}\\${uncMatch[2]}${rest}`, blockedDevice: false }
  }
  const driveMatch = EXTENDED_DRIVE_RE.exec(rawPath)
  if (driveMatch) {
    return { path: driveMatch[1]!.replace(/\//g, '\\'), blockedDevice: false }
  }
  if (isWindowsDevicePathForPlatform(rawPath, platform)) {
    return { path: rawPath, blockedDevice: true }
  }
  return { path: rawPath, blockedDevice: false }
}

function parseWalkablePath(rawPath: string, preferWindows: boolean): WalkablePath | null {
  const driveMatch = WINDOWS_DRIVE_ROOT_RE.exec(rawPath)
  if (driveMatch) {
    const root = `${driveMatch[1]}\\`
    const segments = (driveMatch[2] ?? '').split(/[\\/]+/).filter(Boolean)
    return { windows: true, root, segments }
  }
  const uncMatch = WINDOWS_UNC_ROOT_RE.exec(rawPath)
  if (uncMatch) {
    const root = `\\\\${uncMatch[1]}\\${uncMatch[2]}`
    const segments = (uncMatch[3] ?? '').split(/[\\/]+/).filter(Boolean)
    return { windows: true, root, segments }
  }
  if (rawPath.startsWith('/') && !preferWindows) {
    return { windows: false, root: '/', segments: rawPath.slice(1).split(/\/+/).filter(Boolean) }
  }
  if (rawPath.startsWith('/')) {
    return { windows: false, root: '/', segments: rawPath.slice(1).split(/\/+/).filter(Boolean) }
  }
  return null
}

function joinWalkSegment(base: string, segment: string, windows: boolean): string {
  if (windows) {
    return base.endsWith('\\') ? `${base}${segment}` : `${base}\\${segment}`
  }
  return base === '/' ? `/${segment}` : `${base}/${segment}`
}

function resolveSymlinkTargetLexically(
  linkParent: string,
  rawTarget: string,
  parentWindows: boolean,
  platform: NodeJS.Platform
): { path: string; blockedDevice: boolean } {
  const unwrapped = unwrapExtendedWindowsPath(rawTarget, platform)
  if (unwrapped.blockedDevice) {
    return unwrapped
  }
  const target = unwrapped.path
  if (isWindowsAbsolutePathLike(target) || isWindowsNetworkShareForPlatform(target, platform)) {
    return { path: target, blockedDevice: false }
  }
  if (parentWindows) {
    return { path: win32.resolve(linkParent, target), blockedDevice: false }
  }
  return { path: posix.resolve(linkParent, target), blockedDevice: false }
}

async function isPathNetworkPermitted(
  filePath: string,
  permitNetworkPaths: (paths: readonly string[]) => Promise<readonly boolean[]>,
  platform: NodeJS.Platform
): Promise<boolean> {
  if (isWindowsDevicePathForPlatform(filePath, platform)) {
    return false
  }
  if (!isWindowsNetworkShareForPlatform(filePath, platform)) {
    return true
  }
  const [allowed] = await permitNetworkPaths([filePath])
  return allowed === true
}

type SymlinkWalkResult =
  | { ok: true; resolvedPath: string }
  | { ok: false; reason: 'not-found' | 'outside-mapping' | 'failed' }

/**
 * Walks path segments using async `lstat`/`readlink` BEFORE calling `realpath`/`stat` so a
 * symlink targeting an unapproved Windows UNC host cannot trigger outbound SMB/NTLM (CWE-918).
 */
export async function verifySymlinkChainNetworkPolicy({
  basePath,
  relativeSegments,
  permitNetworkPaths,
  fsOps,
  platform
}: {
  basePath: string
  relativeSegments?: readonly string[]
  permitNetworkPaths: (paths: readonly string[]) => Promise<readonly boolean[]>
  fsOps: RemoteMappedFsOps
  platform: NodeJS.Platform
}): Promise<SymlinkWalkResult> {
  const preferWindows = platform === 'win32' || isWindowsAbsolutePathLike(basePath)
  let current: string
  let windows: boolean
  let queue: string[]

  if (relativeSegments !== undefined) {
    current = basePath
    windows = preferWindows
    queue = [...relativeSegments]
  } else {
    const parsed = parseWalkablePath(basePath, preferWindows)
    if (!parsed) {
      return { ok: false, reason: 'outside-mapping' }
    }
    current = parsed.root
    windows = parsed.windows
    queue = [...parsed.segments]
  }

  let hops = 0
  while (queue.length > 0) {
    const segment = queue.shift()!
    if (segment === '.') {
      continue
    }
    const candidate = joinWalkSegment(current, segment, windows)
    if (!(await isPathNetworkPermitted(candidate, permitNetworkPaths, platform))) {
      return { ok: false, reason: 'outside-mapping' }
    }

    let entry: { isSymbolicLink(): boolean }
    try {
      entry = await fsOps.lstat(candidate)
    } catch (error) {
      return { ok: false, reason: isNotFoundErrno(error) ? 'not-found' : 'failed' }
    }

    if (!entry.isSymbolicLink()) {
      current = candidate
      continue
    }

    hops += 1
    if (hops > MAX_SYMLINK_HOPS) {
      return { ok: false, reason: 'failed' }
    }

    let rawTarget: string
    try {
      rawTarget = await fsOps.readlink(candidate)
    } catch (error) {
      return { ok: false, reason: isNotFoundErrno(error) ? 'not-found' : 'failed' }
    }

    const resolvedTarget = resolveSymlinkTargetLexically(current, rawTarget, windows, platform)
    if (
      resolvedTarget.blockedDevice ||
      !(await isPathNetworkPermitted(resolvedTarget.path, permitNetworkPaths, platform))
    ) {
      return { ok: false, reason: 'outside-mapping' }
    }

    const nextWalk = parseWalkablePath(resolvedTarget.path, preferWindows)
    if (!nextWalk) {
      return { ok: false, reason: 'outside-mapping' }
    }
    current = nextWalk.root
    windows = nextWalk.windows
    queue = [...nextWalk.segments, ...queue]
  }

  return { ok: true, resolvedPath: current }
}
