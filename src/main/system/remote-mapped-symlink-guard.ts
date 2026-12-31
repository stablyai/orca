import { lstat, readlink, realpath, stat } from 'node:fs/promises'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'

const MAX_SYMLINK_HOPS = 32
const EXTENDED_UNC_RE = /^(?:\\\\|\/\/)\?[\\/]UNC[\\/]([^\\/]+)[\\/]([^\\/]+)(?:[\\/]([\s\S]*))?$/i
const EXTENDED_DRIVE_RE = /^(?:\\\\|\/\/)\?[\\/]([A-Za-z]:[\\/][\s\S]*)$/
const WINDOWS_DRIVE_ROOT_RE = /^([A-Za-z]:)[\\/]([\s\S]*)$/
const WINDOWS_DRIVE_RELATIVE_RE = /^[A-Za-z]:(?![\\/])/
const WINDOWS_UNC_ROOT_RE = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/]([\s\S]*))?$/

export type RemoteMappedFsOps = {
  lstat: (filePath: string) => Promise<{ isSymbolicLink(): boolean }>
  readlink: (filePath: string) => Promise<string>
  realpath: (filePath: string) => Promise<string>
  stat: (filePath: string) => Promise<{ isDirectory(): boolean }>
  statBigInt?: (filePath: string) => Promise<{ isDirectory(): boolean; dev: bigint; ino: bigint }>
}

export const DEFAULT_REMOTE_MAPPED_FS_OPS: RemoteMappedFsOps = {
  lstat: (filePath) => lstat(filePath),
  readlink: (filePath) => readlink(filePath),
  realpath: (filePath) => realpath(filePath),
  stat: (filePath) => stat(filePath),
  statBigInt: (filePath) => stat(filePath, { bigint: true })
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

type ParsedPathComponents = {
  windows: boolean
  root: string
  rootKey: string
  caseSensitiveTail: boolean
  segments: string[]
}

function parseAbsoluteComponents(
  rawPath: string,
  platform: NodeJS.Platform
): ParsedPathComponents | null {
  const unwrapped = unwrapExtendedWindowsPath(rawPath, platform)
  if (unwrapped.blockedDevice) {
    return null
  }
  const value = unwrapped.path
  const driveMatch = WINDOWS_DRIVE_ROOT_RE.exec(value)
  if (driveMatch) {
    const drive = driveMatch[1]!.toUpperCase()
    const segments = (driveMatch[2] ?? '').split(/[\\/]+/).filter(Boolean)
    return {
      windows: true,
      root: `${drive}\\`,
      rootKey: drive,
      caseSensitiveTail: false,
      segments
    }
  }
  const uncMatch = WINDOWS_UNC_ROOT_RE.exec(value)
  if (uncMatch) {
    const host = uncMatch[1]!
    const share = uncMatch[2]!
    const root = `\\\\${host}\\${share}`
    const segments = (uncMatch[3] ?? '').split(/[\\/]+/).filter(Boolean)
    const wsl = parseWslUncPath(root)
    return {
      windows: true,
      root,
      rootKey: wsl
        ? `//wsl/${wsl.distro.toLowerCase()}`
        : `//${host.toLowerCase()}/${share.toLowerCase()}`,
      caseSensitiveTail: wsl !== null,
      segments
    }
  }
  if (value.startsWith('/')) {
    const folded = platform === 'darwin' ? value.normalize('NFC') : value
    return {
      windows: false,
      root: '/',
      rootKey: '/',
      caseSensitiveTail: true,
      segments: folded.slice(1).split(/\/+/).filter(Boolean)
    }
  }
  return null
}

function buildWalkPath(root: string, segments: readonly string[], windows: boolean): string {
  if (segments.length === 0) {
    return root
  }
  if (windows) {
    const prefix = root.endsWith('\\') ? root : `${root}\\`
    return `${prefix}${segments.join('\\')}`
  }
  return `/${segments.join('/')}`
}

function joinWalkSegment(base: string, segment: string, windows: boolean): string {
  if (windows) {
    return base.endsWith('\\') ? `${base}${segment}` : `${base}\\${segment}`
  }
  return base === '/' ? `/${segment}` : `${base}/${segment}`
}

/**
 * Verifies realpath containment without blanket Windows lowercasing (CWE-22): exact segment case
 * passes immediately; Windows case-only mismatches must prove identical directory `(dev, ino)`.
 */
export async function isRealpathContainedInPrefix(
  realLocalPrefix: string,
  realTarget: string,
  platform: NodeJS.Platform,
  fsOps: RemoteMappedFsOps
): Promise<boolean> {
  const prefix = parseAbsoluteComponents(realLocalPrefix, platform)
  const target = parseAbsoluteComponents(realTarget, platform)
  if (!prefix || !target || prefix.rootKey !== target.rootKey) {
    return false
  }
  if (target.segments.length < prefix.segments.length) {
    return false
  }
  const exactMatch = prefix.segments.every((segment, index) => target.segments[index] === segment)
  if (exactMatch) {
    return true
  }
  if (platform !== 'win32' || !prefix.windows || prefix.caseSensitiveTail) {
    return false
  }
  const foldedMatch = prefix.segments.every(
    (segment, index) => target.segments[index]!.toLowerCase() === segment.toLowerCase()
  )
  if (!foldedMatch || !fsOps.statBigInt) {
    return false
  }
  const targetAncestor = buildWalkPath(
    target.root,
    target.segments.slice(0, prefix.segments.length),
    true
  )
  try {
    const [prefixStat, ancestorStat] = await Promise.all([
      fsOps.statBigInt(realLocalPrefix),
      fsOps.statBigInt(targetAncestor)
    ])
    return (
      prefixStat.isDirectory() &&
      ancestorStat.isDirectory() &&
      prefixStat.ino !== 0n &&
      prefixStat.dev === ancestorStat.dev &&
      prefixStat.ino === ancestorStat.ino
    )
  } catch {
    return false
  }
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

type WalkState = {
  windows: boolean
  root: string
  resolvedSegments: string[]
  queue: string[]
}

async function applySymlinkTarget(
  state: WalkState,
  rawTarget: string,
  permitNetworkPaths: (paths: readonly string[]) => Promise<readonly boolean[]>,
  platform: NodeJS.Platform
): Promise<boolean> {
  const unwrapped = unwrapExtendedWindowsPath(rawTarget, platform)
  if (unwrapped.blockedDevice) {
    return false
  }
  const target = unwrapped.path
  if ((state.windows || platform === 'win32') && WINDOWS_DRIVE_RELATIVE_RE.test(target)) {
    return false
  }
  if (isWindowsAbsolutePathLike(target) || isWindowsNetworkShareForPlatform(target, platform)) {
    if (!(await isPathNetworkPermitted(target, permitNetworkPaths, platform))) {
      return false
    }
    const parsed = parseAbsoluteComponents(target, platform)
    if (!parsed) {
      return false
    }
    state.windows = parsed.windows
    state.root = parsed.root
    state.resolvedSegments = []
    state.queue = [...parsed.segments, ...state.queue]
    return true
  }
  if (state.windows && (target.startsWith('\\') || target.startsWith('/'))) {
    const rawSegments = target
      .slice(1)
      .split(/[\\/]+/)
      .filter(Boolean)
    state.resolvedSegments = []
    state.queue = [...rawSegments, ...state.queue]
    return true
  }
  if (!state.windows && target.startsWith('/')) {
    const rawSegments = target.slice(1).split(/\/+/).filter(Boolean)
    state.root = '/'
    state.resolvedSegments = []
    state.queue = [...rawSegments, ...state.queue]
    return true
  }
  // Preserve `..` segments verbatim so they apply strictly after preceding symlink hops resolve.
  const relativeSegments = state.windows
    ? target.split(/[\\/]+/).filter(Boolean)
    : target.split(/\/+/).filter(Boolean)
  state.queue = [...relativeSegments, ...state.queue]
  return true
}

type SymlinkWalkResult =
  | { ok: true; resolvedPath: string }
  | { ok: false; reason: 'not-found' | 'outside-mapping' | 'failed' }

/**
 * Walks path segments left-to-right using async `lstat`/`readlink` BEFORE calling `realpath`/`stat`
 * so `..` applies after preceding symlink hops and unapproved Windows UNC targets cannot trigger
 * outbound SMB/NTLM (CWE-918).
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
  const parsed = parseAbsoluteComponents(basePath, platform)
  if (!parsed) {
    return { ok: false, reason: 'outside-mapping' }
  }
  const state: WalkState =
    relativeSegments !== undefined
      ? {
          windows: parsed.windows,
          root: parsed.root,
          resolvedSegments: [...parsed.segments],
          queue: [...relativeSegments]
        }
      : {
          windows: parsed.windows,
          root: parsed.root,
          resolvedSegments: [],
          queue: [...parsed.segments]
        }

  let hops = 0
  while (state.queue.length > 0) {
    const segment = state.queue.shift()!
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      state.resolvedSegments.pop()
      continue
    }
    const candidate = joinWalkSegment(
      buildWalkPath(state.root, state.resolvedSegments, state.windows),
      segment,
      state.windows
    )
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
      state.resolvedSegments.push(segment)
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

    if (!(await applySymlinkTarget(state, rawTarget, permitNetworkPaths, platform))) {
      return { ok: false, reason: 'outside-mapping' }
    }
  }

  return {
    ok: true,
    resolvedPath: buildWalkPath(state.root, state.resolvedSegments, state.windows)
  }
}
