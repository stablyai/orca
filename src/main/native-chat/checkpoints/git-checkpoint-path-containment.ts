import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { checkpointWslDistro } from './git-checkpoint-env'

const WINDOWS_UNSAFE_WSL_PUNCTUATION = /[\\:*?"<>|]/
const WINDOWS_RESERVED_DEVICE_NAME =
  /^(?:con|prn|aux|nul|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i

export function toHostFsPath(filePath: string, wslDistro: string | undefined): string {
  return wslDistro && process.platform === 'win32'
    ? toWindowsWslUncPath(filePath, wslDistro)
    : filePath
}

/** Where a host path lies in a distro. Null elsewhere, also for a drive letter that leads into one. */
export const distroPathOf = (hostPath: string) => parseWslUncPath(hostPath)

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

async function isBareGitRepoDir(dirPath: string, names: readonly string[]): Promise<boolean> {
  if (!names.includes('HEAD') || !names.includes('objects') || !names.includes('refs')) {
    return false
  }
  try {
    const [headInfo, objInfo, refsInfo] = await Promise.all([
      lstat(path.join(dirPath, 'HEAD')),
      lstat(path.join(dirPath, 'objects')),
      lstat(path.join(dirPath, 'refs'))
    ])
    if (!headInfo.isFile() || !objInfo.isDirectory() || !refsInfo.isDirectory()) {
      return false
    }
    const head = (await readFile(path.join(dirPath, 'HEAD'), 'utf8')).trim()
    return head.startsWith('ref:') || /^[0-9a-f]{40,64}$/.test(head)
  } catch {
    return false
  }
}

export type DirectoryTreeSnapshot = {
  digest: string
  hasBareGitRepo: boolean
}

/**
 * Deterministic SHA-256 fingerprint of a directory tree's structure and per-entry identities
 * (without following symlinks) plus bare-repo detection so post-rename verification detects swaps/additions.
 */
export async function snapshotDirectoryTree(
  hostDirPath: string
): Promise<DirectoryTreeSnapshot | null> {
  try {
    const hash = createHash('sha256')
    let hasBareGitRepo = false
    const walk = async (current: string, relPrefix: string, isRoot: boolean): Promise<boolean> => {
      const info = await lstat(current, { bigint: true })
      if (isRoot && !info.isDirectory()) {
        return false
      }
      // Omit ctimeNs on the root dir because rename() updates the moved directory's ctime when relinking `..`.
      hash.update(
        isRoot
          ? `${relPrefix}\0${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}\n`
          : `${relPrefix}\0${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}\n`
      )
      if (!info.isDirectory()) {
        return true
      }
      const names = (await readdir(current)).toSorted()
      if (!hasBareGitRepo && (await isBareGitRepoDir(current, names))) {
        hasBareGitRepo = true
      }
      for (const name of names) {
        const childRel = relPrefix ? `${relPrefix}/${name}` : name
        if (!(await walk(path.join(current, name), childRel, false))) {
          return false
        }
      }
      return true
    }
    return (await walk(hostDirPath, '', true))
      ? { digest: hash.digest('hex'), hasBareGitRepo }
      : null
  } catch {
    return null
  }
}

export function isHostPathContainedIn(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
}

/** Fingerprint ancestor `.gitignore` and `.gitattributes` files from `hostRoot` down to `relPath`'s parent. */
export async function snapshotPolicyFilesForPath(
  hostRoot: string,
  relPath: string,
  gitInfoExcludePath?: string | null,
  extraPolicyFiles?: readonly string[]
): Promise<string> {
  const dirs = ['']
  const parts = relPath.replace(/\/+$/, '').split('/')
  let prefix = ''
  for (let i = 0; i + 1 < parts.length; i++) {
    prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]!
    dirs.push(prefix)
  }
  const files: string[] = []
  if (gitInfoExcludePath) {
    files.push(gitInfoExcludePath)
  }
  for (const dir of dirs) {
    const base = dir ? path.join(hostRoot, dir) : hostRoot
    files.push(path.join(base, '.gitignore'), path.join(base, '.gitattributes'))
  }
  if (extraPolicyFiles) {
    for (const file of extraPolicyFiles) {
      if (file) {
        files.push(file)
      }
    }
  }
  const partsOut = await Promise.all(
    files.map(async (file) => {
      try {
        const info = await lstat(file, { bigint: true })
        return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
      } catch {
        return '-'
      }
    })
  )
  return partsOut.join('\0')
}
