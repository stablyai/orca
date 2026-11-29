import { posix, win32 } from 'node:path'
import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike,
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import { botsRootFolder } from './bot-home'

type BotHomePathFlavor = 'windows' | 'posix' | 'relative'

function botHomePathFlavor(rawPath: string): BotHomePathFlavor | null {
  if (!rawPath || !rawPath.trim() || rawPath.includes('\0')) {
    return null
  }
  const normalized = rawPath.normalize('NFC')
  if (isWindowsAbsolutePathLike(normalized)) {
    if (normalized.startsWith('\\\\') || normalized.startsWith('//')) {
      return /^[/\\]{2}[^/\\]+[/\\][^/\\]+/.test(normalized) ? 'windows' : null
    }
    return 'windows'
  }
  if (normalized.startsWith('//') || normalized.startsWith('\\\\')) {
    return null
  }
  return normalized.startsWith('/') ? 'posix' : 'relative'
}

function resolveContainedPath(
  basePath: string,
  targetPath: string,
  flavor: BotHomePathFlavor
): string {
  if (flavor === 'relative') {
    const normalized = posix.normalize(targetPath.replaceAll('\\', '/')).replace(/\/+$/, '')
    return `/${normalized}`
  }
  return resolveRuntimePath(basePath, targetPath, flavor)
}

function hasDotTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]+/).includes('..')
}

export function joinBotHomePath(basePath: string, ...segments: string[]): string {
  return isWindowsAbsolutePathLike(basePath.normalize('NFC'))
    ? win32.join(basePath, ...segments)
    : posix.join(basePath, ...segments)
}

/** Resolves `targetPath` from `basePath` using `anchorPath`'s OS flavor without folding Unicode or WSL Linux case. */
export function resolveBotHostPath(anchorPath: string, basePath: string, targetPath = ''): string {
  if (isWindowsAbsolutePathLike(anchorPath)) {
    const resolved = targetPath ? win32.resolve(basePath, targetPath) : win32.resolve(basePath)
    const trimmed = /^[A-Za-z]:\\$/.test(resolved) ? resolved : resolved.replace(/\\+$/, '')
    const wsl = parseWslUncPath(trimmed)
    if (wsl) {
      const normalizedLinux = posix.normalize(wsl.linuxPath)
      const linuxTail = normalizedLinux === '/' ? '' : normalizedLinux.replace(/\/+$/, '')
      return `//wsl.localhost/${wsl.distro.toLowerCase()}${linuxTail || '/'}`
    }
    return trimmed.toLowerCase()
  }
  const resolved = targetPath ? posix.resolve(basePath, targetPath) : posix.resolve(basePath)
  return resolved === '/' ? '/' : resolved.replace(/\/+$/, '')
}

export function sameBotHostPath(anchorPath: string, left: string, right: string): boolean {
  return resolveBotHostPath(anchorPath, left) === resolveBotHostPath(anchorPath, right)
}

/** Ensures `folder` is a direct `<botsRoot>/<slug>` child and never an external workspace or sibling prefix. */
export function assertManagedBotHomePath(
  folder: string,
  botsRoot: string = botsRootFolder(),
  expectedFolder?: string
): string {
  const rootFlavor = botHomePathFlavor(botsRoot)
  const folderFlavor = botHomePathFlavor(folder)
  if (
    !rootFlavor ||
    rootFlavor !== folderFlavor ||
    botsRoot === '.' ||
    hasDotTraversalSegment(botsRoot) ||
    hasDotTraversalSegment(folder)
  ) {
    throw new Error('bot_home_outside_root')
  }
  if (
    expectedFolder !== undefined &&
    (!expectedFolder ||
      expectedFolder === '.' ||
      expectedFolder === '..' ||
      /[\\/\0]/.test(expectedFolder))
  ) {
    throw new Error('bot_home_outside_root')
  }
  const resolvedRoot = resolveContainedPath(botsRoot, botsRoot, rootFlavor)
  const resolvedFolder = resolveContainedPath(botsRoot, folder, rootFlavor)
  const rel = relativePathInsideRoot(resolvedRoot, resolvedFolder)
  if (
    rel === null ||
    rel === '' ||
    rel === '.' ||
    rel === '..' ||
    rel.includes('/') ||
    rel.includes('\\')
  ) {
    throw new Error('bot_home_outside_root')
  }
  if (expectedFolder !== undefined) {
    const caseInsensitive = isCaseInsensitiveRuntimeRoot(resolvedRoot)
    const actual = caseInsensitive ? rel.normalize('NFC').toLowerCase() : rel.normalize('NFC')
    const expected = caseInsensitive
      ? expectedFolder.normalize('NFC').toLowerCase()
      : expectedFolder.normalize('NFC')
    if (actual !== expected) {
      throw new Error('bot_home_outside_root')
    }
  }
  return rootFlavor === 'relative' ? resolvedFolder.slice(1) : resolvedFolder
}

/** Ensures `targetPath` stays strictly inside `botHomePath` (and inside `botsRoot` when given). */
export function assertPathInsideBotHome(
  botHomePath: string,
  targetPath: string,
  botsRoot?: string
): string {
  if (botsRoot !== undefined) {
    assertManagedBotHomePath(botHomePath, botsRoot)
  }
  const homeFlavor = botHomePathFlavor(botHomePath)
  const targetFlavor = botHomePathFlavor(targetPath)
  if (
    !homeFlavor ||
    homeFlavor !== targetFlavor ||
    botHomePath === '.' ||
    hasDotTraversalSegment(botHomePath) ||
    hasDotTraversalSegment(targetPath)
  ) {
    throw new Error('bot_home_outside_root')
  }
  const resolvedHome = resolveContainedPath(botHomePath, botHomePath, homeFlavor)
  const resolvedTarget = resolveContainedPath(botHomePath, targetPath, homeFlavor)
  const rel = relativePathInsideRoot(resolvedHome, resolvedTarget)
  if (
    rel === null ||
    rel === '' ||
    rel.split(/[\\/]/).some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('bot_home_outside_root')
  }
  return homeFlavor === 'relative' ? resolvedTarget.slice(1) : resolvedTarget
}
