import path from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { checkpointWslDistro } from './git-checkpoint-env'

const WINDOWS_UNSAFE_WSL_PUNCTUATION = /[\\:*?"<>|]/
const WINDOWS_RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

function toHostFsPath(filePath: string, wslDistro: string | undefined): string {
  return wslDistro && process.platform === 'win32'
    ? toWindowsWslUncPath(filePath, wslDistro)
    : filePath
}

function hasUnsafeWslCodeUnit(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    // Control chars and WSL 9P Private Use Area remappings (U+F000-U+F0FF) can alias special chars on Windows.
    if (code < 0x20 || (code >= 0xf000 && code <= 0xf0ff)) {
      return true
    }
  }
  return false
}

/** Reject WSL Linux paths whose segments alias or reinterpret paths when mapped to Windows UNC. */
export function isSafeWslHostPosixPath(linuxPath: string): boolean {
  if (!linuxPath.startsWith('/') || linuxPath.includes('\\') || hasUnsafeWslCodeUnit(linuxPath)) {
    return false
  }
  const segments = linuxPath.split('/')
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i]!
    if (!segment) {
      continue
    }
    if (
      segment === '.' ||
      segment === '..' ||
      WINDOWS_UNSAFE_WSL_PUNCTUATION.test(segment) ||
      segment.endsWith(' ') ||
      segment.endsWith('.') ||
      WINDOWS_RESERVED_DEVICE_NAME.test(segment)
    ) {
      return false
    }
  }
  return true
}

function resolveContainedWslTarget(
  rootPosix: string,
  cleanRel: string,
  distro: string
): { hostBaseDir: string; hostPath: string } | null {
  if (cleanRel.includes('\\') || hasUnsafeWslCodeUnit(cleanRel) || cleanRel.startsWith('/')) {
    return null
  }
  const normalizedRoot = path.posix.resolve(rootPosix)
  const joined = path.posix.resolve(normalizedRoot, cleanRel)
  const rel = path.posix.relative(normalizedRoot, joined)
  if (!rel || rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
    return null
  }
  if (!isSafeWslHostPosixPath(normalizedRoot) || !isSafeWslHostPosixPath(joined)) {
    return null
  }
  if (
    parseWslUncPath(toWindowsWslUncPath(normalizedRoot, distro))?.linuxPath !== normalizedRoot ||
    parseWslUncPath(toWindowsWslUncPath(joined, distro))?.linuxPath !== joined
  ) {
    return null
  }
  return {
    hostBaseDir: toHostFsPath(normalizedRoot, distro),
    hostPath: toHostFsPath(joined, distro)
  }
}

/** Resolve `relPath` under `baseDir` with strict lexical workspace containment across POSIX, Windows, and WSL. */
export function resolveContainedHostTarget(
  baseDir: string,
  relPath: string,
  wslDistro?: string | null
): { hostBaseDir: string; hostPath: string } | null {
  const cleanRel = relPath.replace(/\/+$/, '')
  if (!cleanRel || cleanRel === '.') {
    return null
  }
  const parsedWsl = parseWslUncPath(baseDir)
  if (parsedWsl) {
    return resolveContainedWslTarget(parsedWsl.linuxPath, cleanRel, parsedWsl.distro)
  }
  const distro = checkpointWslDistro(baseDir, wslDistro)
  if (distro && baseDir.startsWith('/')) {
    return resolveContainedWslTarget(baseDir, cleanRel, distro)
  }
  const rootAbs = path.resolve(baseDir)
  const targetAbs = path.resolve(rootAbs, cleanRel)
  const rel = path.relative(rootAbs, targetAbs)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null
  }
  return { hostBaseDir: rootAbs, hostPath: targetAbs }
}
