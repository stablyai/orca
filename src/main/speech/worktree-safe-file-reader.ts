import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isSensitiveOrExcludedPath } from '#shared/speech/dictation/dictation-symbol-extractor'
import {
  isDescendantOrEqualAsync,
  isDescendantOrEqualExact
} from '../filesystem/local-file-io/filesystem-path-containment'

const BINARY_PROBE_BYTES = 8 * 1024
const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const NONBLOCK_FLAG = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
const DIRECTORY_FLAG = typeof fsConstants.O_DIRECTORY === 'number' ? fsConstants.O_DIRECTORY : 0

const OPEN_READ_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | NOFOLLOW_FLAG | NONBLOCK_FLAG
const OPEN_DIR_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | DIRECTORY_FLAG | NOFOLLOW_FLAG

export type WorkspaceScannerFsOps = {
  lstat: (path: string) => Promise<Stats>
  open: (path: string, flags: number) => Promise<FileHandle>
  realpath: (path: string) => Promise<string>
}

export const DEFAULT_SCANNER_FS_OPS: WorkspaceScannerFsOps = {
  lstat: (filePath) => lstat(filePath),
  open: (filePath, flags) => open(filePath, flags),
  realpath: (filePath) => realpath(filePath)
}

type VerifiedDirSegment = {
  path: string
  dev: number
  ino: number
}

export function resolveWorktreeRelativeSegments(
  worktreeRootRealPath: string,
  candidatePath: string,
  rawWorktreePath?: string
): { relativePath: string; segments: string[]; targetPath: string } | null {
  if (!candidatePath || candidatePath.includes('\0')) {
    return null
  }
  const resolvedCandidate = resolve(worktreeRootRealPath, candidatePath)
  let rel: string | null = null
  if (isDescendantOrEqualExact(resolvedCandidate, worktreeRootRealPath)) {
    rel = relative(worktreeRootRealPath, resolvedCandidate)
  } else if (rawWorktreePath) {
    const resolvedRawRoot = resolve(rawWorktreePath)
    const resolvedFromRaw = resolve(resolvedRawRoot, candidatePath)
    if (isDescendantOrEqualExact(resolvedFromRaw, resolvedRawRoot)) {
      rel = relative(resolvedRawRoot, resolvedFromRaw)
    }
  }
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    return null
  }
  const segments = rel.split(sep).filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return null
  }
  if (isSensitiveOrExcludedPath(rel)) {
    return null
  }
  return {
    relativePath: rel,
    segments,
    targetPath: join(worktreeRootRealPath, ...segments)
  }
}

async function readBoundedTextFromHandle(
  handle: FileHandle,
  maxBytes: number
): Promise<string | null> {
  const buffer = Buffer.allocUnsafe(maxBytes)
  const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
  if (bytesRead === 0) {
    return ''
  }
  const probeLen = Math.min(bytesRead, BINARY_PROBE_BYTES)
  if (buffer.subarray(0, probeLen).includes(0)) {
    return null
  }
  return buffer.subarray(0, bytesRead).toString('utf8')
}

async function closeQuietly(handle: FileHandle | null): Promise<void> {
  if (!handle) {
    return
  }
  try {
    await handle.close()
  } catch {
    // Ignore close errors on an already-closed descriptor.
  }
}

/** On Linux, walks every directory segment through `/proc/self/fd/<fd>` with `O_NOFOLLOW` so
 *  swapping any intermediate directory component to a symlink cannot escape the worktree root. */
async function readLinuxRootPinnedTextFile(
  worktreeRootRealPath: string,
  segments: readonly string[],
  maxBytes: number,
  fsOps: WorkspaceScannerFsOps
): Promise<string | null> {
  let dirHandle: FileHandle | null = null
  let fileHandle: FileHandle | null = null
  try {
    dirHandle = await fsOps.open(worktreeRootRealPath, fsConstants.O_RDONLY | DIRECTORY_FLAG)
    for (let index = 0; index < segments.length - 1; index += 1) {
      const nextHandle = await fsOps.open(
        join(`/proc/self/fd/${dirHandle.fd}`, segments[index]!),
        OPEN_DIR_NOFOLLOW_FLAGS
      )
      await closeQuietly(dirHandle)
      dirHandle = nextHandle
    }
    const leaf = segments.at(-1)!
    fileHandle = await fsOps.open(
      join(`/proc/self/fd/${dirHandle.fd}`, leaf),
      OPEN_READ_NOFOLLOW_FLAGS
    )
    await closeQuietly(dirHandle)
    dirHandle = null
    const openedStat = await fileHandle.stat()
    if (!openedStat.isFile()) {
      return null
    }
    return await readBoundedTextFromHandle(fileHandle, maxBytes)
  } catch {
    return null
  } finally {
    await closeQuietly(fileHandle)
    await closeQuietly(dirHandle)
  }
}

async function walkAndPinDirectories(
  worktreeRootRealPath: string,
  dirSegments: readonly string[],
  fsOps: WorkspaceScannerFsOps
): Promise<VerifiedDirSegment[] | null> {
  const verified: VerifiedDirSegment[] = []
  let current = worktreeRootRealPath
  for (const segment of dirSegments) {
    current = join(current, segment)
    const info = await fsOps.lstat(current)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return null
    }
    verified.push({ path: current, dev: info.dev, ino: info.ino })
  }
  return verified
}

async function verifyDirectoriesStillPinned(
  verifiedDirs: readonly VerifiedDirSegment[],
  fsOps: WorkspaceScannerFsOps
): Promise<boolean> {
  for (const expected of verifiedDirs) {
    const info = await fsOps.lstat(expected.path)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return false
    }
    if (expected.ino !== 0 && (info.dev !== expected.dev || info.ino !== expected.ino)) {
      return false
    }
  }
  return true
}

/**
 * Opens and reads up to `maxBytes` from a file strictly bound to `worktreeRootRealPath`.
 * Closes CWE-367 directory-swap and leaf-symlink TOCTOU races using Linux `/proc/self/fd`
 * root-pinned `O_NOFOLLOW` traversal or cross-platform pre/post component `lstat` + `fstat` binding.
 */
export async function readVerifiedWorktreeTextFile(
  worktreeRootRealPath: string,
  candidatePath: string,
  maxBytes: number,
  options: { rawWorktreePath?: string; fsOps?: WorkspaceScannerFsOps } = {}
): Promise<string | null> {
  const fsOps = options.fsOps ?? DEFAULT_SCANNER_FS_OPS
  const parsed = resolveWorktreeRelativeSegments(
    worktreeRootRealPath,
    candidatePath,
    options.rawWorktreePath
  )
  if (!parsed) {
    return null
  }
  if (process.platform === 'linux' && fsOps === DEFAULT_SCANNER_FS_OPS) {
    return readLinuxRootPinnedTextFile(worktreeRootRealPath, parsed.segments, maxBytes, fsOps)
  }

  let handle: FileHandle | null = null
  try {
    const dirSegments = parsed.segments.slice(0, -1)
    const verifiedDirs = await walkAndPinDirectories(worktreeRootRealPath, dirSegments, fsOps)
    if (!verifiedDirs) {
      return null
    }
    const preFileStat = await fsOps.lstat(parsed.targetPath)
    if (preFileStat.isSymbolicLink() || !preFileStat.isFile()) {
      return null
    }
    handle = await fsOps.open(parsed.targetPath, OPEN_READ_NOFOLLOW_FLAGS)
    const openedStat = await handle.stat()
    if (!openedStat.isFile()) {
      return null
    }
    if (
      preFileStat.ino !== 0 &&
      (openedStat.dev !== preFileStat.dev || openedStat.ino !== preFileStat.ino)
    ) {
      return null
    }
    // Re-verify every intermediate directory, leaf identity, and realpath AFTER open so a
    // directory swap before lstat/open (even if swapped back afterward) cannot escape the root.
    if (!(await verifyDirectoriesStillPinned(verifiedDirs, fsOps))) {
      return null
    }
    const postFileStat = await fsOps.lstat(parsed.targetPath)
    if (
      postFileStat.isSymbolicLink() ||
      !postFileStat.isFile() ||
      (openedStat.ino !== 0 &&
        (postFileStat.dev !== openedStat.dev || postFileStat.ino !== openedStat.ino))
    ) {
      return null
    }
    const postRealPath = await fsOps.realpath(parsed.targetPath)
    if (!(await isDescendantOrEqualAsync(postRealPath, worktreeRootRealPath))) {
      return null
    }
    const postRel = relative(worktreeRootRealPath, postRealPath)
    if (!postRel || isSensitiveOrExcludedPath(postRel)) {
      return null
    }
    return await readBoundedTextFromHandle(handle, maxBytes)
  } catch {
    return null
  } finally {
    await closeQuietly(handle)
  }
}

export async function verifyContainedWorktreeDraftPath(
  worktreeRootRealPath: string,
  candidatePath: string,
  rawWorktreePath: string,
  fsOps: WorkspaceScannerFsOps = DEFAULT_SCANNER_FS_OPS
): Promise<string | null> {
  const parsed = resolveWorktreeRelativeSegments(
    worktreeRootRealPath,
    candidatePath,
    rawWorktreePath
  )
  if (!parsed) {
    return null
  }
  try {
    const dirSegments = parsed.segments.slice(0, -1)
    if (!(await walkAndPinDirectories(worktreeRootRealPath, dirSegments, fsOps))) {
      return null
    }
    const fileInfo = await fsOps.lstat(parsed.targetPath)
    if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) {
      return null
    }
    const real = await fsOps.realpath(parsed.targetPath)
    if (!(await isDescendantOrEqualAsync(real, worktreeRootRealPath))) {
      return null
    }
    const rel = relative(worktreeRootRealPath, real)
    return rel && !isSensitiveOrExcludedPath(rel) ? parsed.targetPath : null
  } catch {
    return null
  }
}
