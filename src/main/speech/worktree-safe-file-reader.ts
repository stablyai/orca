import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, open, readlink, realpath, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isSensitiveOrExcludedPath } from '#shared/speech/dictation/dictation-symbol-extractor'
import {
  isDescendantOrEqualAsync,
  isDescendantOrEqualExact
} from '../filesystem/local-file-io/filesystem-path-containment'
import {
  readMacOsRootPinnedBatch,
  resolveMacOsHandlePathsViaLsof
} from './worktree-macos-pinned-reader'
import { readWindowsRootPinnedBatch } from './worktree-windows-pinned-reader'

const BINARY_PROBE_BYTES = 8 * 1024
const MAX_OPEN_HANDLE_BATCH = 24

const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const NONBLOCK_FLAG = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
const DIRECTORY_FLAG = typeof fsConstants.O_DIRECTORY === 'number' ? fsConstants.O_DIRECTORY : 0

const OPEN_READ_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | NOFOLLOW_FLAG | NONBLOCK_FLAG
const OPEN_DIR_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | DIRECTORY_FLAG | NOFOLLOW_FLAG

export type WorkspaceScannerFsOps = {
  lstat: (path: string) => Promise<Stats>
  open: (path: string, flags: number) => Promise<FileHandle>
  realpath: (path: string) => Promise<string>
  resolveHandlePaths?: (
    handles: readonly FileHandle[],
    signal?: AbortSignal
  ) => Promise<(string | null)[]>
}

export const DEFAULT_SCANNER_FS_OPS: WorkspaceScannerFsOps = {
  lstat: (filePath) => lstat(filePath),
  open: (filePath, flags) => open(filePath, flags),
  realpath: (filePath) => realpath(filePath)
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

function isVerifiedContainedHandlePath(
  worktreeRootRealPath: string,
  fdRealPath: string | null
): boolean {
  if (!fdRealPath || fdRealPath.includes('\0') || fdRealPath.endsWith(' (deleted)')) {
    return false
  }
  if (!isDescendantOrEqualExact(fdRealPath, worktreeRootRealPath)) {
    return false
  }
  const rel = relative(worktreeRootRealPath, fdRealPath)
  return Boolean(
    rel &&
    rel !== '.' &&
    !rel.startsWith('..') &&
    !isAbsolute(rel) &&
    !isSensitiveOrExcludedPath(rel)
  )
}

/**
 * Resolves the kernel canonical path of each already-opened file handle.
 * Fails closed (`null`) on platforms without an fd-bound path verifier so repeated directory
 * swaps cannot bypass containment via separate pathname checks.
 */
async function defaultResolveHandlePaths(
  handles: readonly FileHandle[],
  signal?: AbortSignal
): Promise<(string | null)[]> {
  if (handles.length === 0 || signal?.aborted) {
    return handles.map(() => null)
  }
  if (process.platform === 'linux') {
    return Promise.all(
      handles.map((handle) => readlink(`/proc/self/fd/${handle.fd}`).catch(() => null))
    )
  }
  if (process.platform === 'darwin') {
    return resolveMacOsHandlePathsViaLsof(handles, signal)
  }
  return handles.map(() => null)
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
    const fdPath = await readlink(`/proc/self/fd/${fileHandle.fd}`).catch(() => null)
    if (!isVerifiedContainedHandlePath(worktreeRootRealPath, fdPath)) {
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

async function openRegularCandidateHandle(
  targetPath: string,
  fsOps: WorkspaceScannerFsOps
): Promise<FileHandle | null> {
  let handle: FileHandle | null = null
  try {
    const preFileStat = await fsOps.lstat(targetPath)
    if (preFileStat.isSymbolicLink() || !preFileStat.isFile()) {
      return null
    }
    handle = await fsOps.open(targetPath, OPEN_READ_NOFOLLOW_FLAGS)
    const openedStat = await handle.stat()
    if (!openedStat.isFile()) {
      await closeQuietly(handle)
      return null
    }
    return handle
  } catch {
    await closeQuietly(handle)
    return null
  }
}

async function readHandleBoundChunk(
  worktreeRootRealPath: string,
  entries: readonly { index: number; targetPath: string }[],
  maxBytes: number,
  fsOps: WorkspaceScannerFsOps,
  signal: AbortSignal | undefined,
  results: (string | null)[]
): Promise<void> {
  const opened: { index: number; handle: FileHandle }[] = []
  try {
    for (const entry of entries) {
      if (signal?.aborted) {
        break
      }
      const handle = await openRegularCandidateHandle(entry.targetPath, fsOps)
      if (handle) {
        opened.push({ index: entry.index, handle })
      }
    }
    if (opened.length === 0 || signal?.aborted) {
      return
    }
    const resolvePaths = fsOps.resolveHandlePaths ?? defaultResolveHandlePaths
    const fdPaths = await resolvePaths(
      opened.map((item) => item.handle),
      signal
    )
    for (let i = 0; i < opened.length; i += 1) {
      if (signal?.aborted) {
        break
      }
      if (!isVerifiedContainedHandlePath(worktreeRootRealPath, fdPaths[i] ?? null)) {
        continue
      }
      results[opened[i]!.index] = await readBoundedTextFromHandle(
        opened[i]!.handle,
        maxBytes
      ).catch(() => null)
    }
  } finally {
    await Promise.all(opened.map((item) => closeQuietly(item.handle)))
  }
}

/**
 * Opens and reads up to `maxBytes` from a batch of files strictly bound to `worktreeRootRealPath`.
 * Uses Linux `/proc/self/fd` traversal + `readlink`, macOS `fchdir` + `O_NOFOLLOW` + `F_GETPATH`,
 * Windows handle-bound `GetFinalPathNameByHandleW` + `ReadFile` via `@orca/windows-security`, and
 * fails closed whenever fd/handle-bound containment verification is unavailable.
 */
export async function readVerifiedWorktreeTextFiles(
  worktreeRootRealPath: string,
  candidatePaths: readonly string[],
  maxBytes: number,
  options: { rawWorktreePath?: string; fsOps?: WorkspaceScannerFsOps; signal?: AbortSignal } = {}
): Promise<(string | null)[]> {
  const results: (string | null)[] = candidatePaths.map(() => null)
  if (candidatePaths.length === 0 || options.signal?.aborted) {
    return results
  }
  const fsOps = options.fsOps ?? DEFAULT_SCANNER_FS_OPS
  const valid: { index: number; segments: string[]; targetPath: string }[] = []
  for (let index = 0; index < candidatePaths.length; index += 1) {
    const parsed = resolveWorktreeRelativeSegments(
      worktreeRootRealPath,
      candidatePaths[index]!,
      options.rawWorktreePath
    )
    if (parsed) {
      valid.push({ index, segments: parsed.segments, targetPath: parsed.targetPath })
    }
  }
  if (valid.length === 0) {
    return results
  }
  if (fsOps === DEFAULT_SCANNER_FS_OPS && process.platform === 'linux') {
    for (const entry of valid) {
      if (options.signal?.aborted) {
        break
      }
      results[entry.index] = await readLinuxRootPinnedTextFile(
        worktreeRootRealPath,
        entry.segments,
        maxBytes,
        fsOps
      )
    }
    return results
  }
  if (fsOps === DEFAULT_SCANNER_FS_OPS && process.platform === 'darwin') {
    const contents = await readMacOsRootPinnedBatch(
      worktreeRootRealPath,
      valid.map((entry) => entry.segments),
      maxBytes,
      (fdPath) => isVerifiedContainedHandlePath(worktreeRootRealPath, fdPath),
      options.signal
    )
    for (let i = 0; i < valid.length; i += 1) {
      results[valid[i]!.index] = contents[i] ?? null
    }
    return results
  }
  if (fsOps === DEFAULT_SCANNER_FS_OPS && process.platform === 'win32') {
    const contents = await readWindowsRootPinnedBatch(
      worktreeRootRealPath,
      valid.map((entry) => entry.targetPath),
      maxBytes,
      { signal: options.signal }
    )
    for (let i = 0; i < valid.length; i += 1) {
      results[valid[i]!.index] = contents[i] ?? null
    }
    return results
  }
  for (let offset = 0; offset < valid.length; offset += MAX_OPEN_HANDLE_BATCH) {
    if (options.signal?.aborted) {
      break
    }
    await readHandleBoundChunk(
      worktreeRootRealPath,
      valid.slice(offset, offset + MAX_OPEN_HANDLE_BATCH),
      maxBytes,
      fsOps,
      options.signal,
      results
    )
  }
  return results
}

/** Single-file convenience wrapper over `readVerifiedWorktreeTextFiles`. */
export async function readVerifiedWorktreeTextFile(
  worktreeRootRealPath: string,
  candidatePath: string,
  maxBytes: number,
  options: { rawWorktreePath?: string; fsOps?: WorkspaceScannerFsOps; signal?: AbortSignal } = {}
): Promise<string | null> {
  const [content] = await readVerifiedWorktreeTextFiles(
    worktreeRootRealPath,
    [candidatePath],
    maxBytes,
    options
  )
  return content ?? null
}

async function verifyDirectoriesNonSymlink(
  worktreeRootRealPath: string,
  dirSegments: readonly string[],
  fsOps: WorkspaceScannerFsOps
): Promise<boolean> {
  let current = worktreeRootRealPath
  for (const segment of dirSegments) {
    current = join(current, segment)
    const info = await fsOps.lstat(current)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return false
    }
  }
  return true
}

/** Validates in-memory editor draft paths (no disk bytes are read from the target path). */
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
    if (
      !(await verifyDirectoriesNonSymlink(
        worktreeRootRealPath,
        parsed.segments.slice(0, -1),
        fsOps
      ))
    ) {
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
