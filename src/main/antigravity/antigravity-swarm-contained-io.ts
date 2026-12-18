// Contained-open file I/O binding realpath containment and inode identity directly to the opened
// FileHandle, plus nonblocking opens so FIFO/special files never stall Swarm reads.

import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import type {
  AntigravitySwarmFrameMimeType,
  AntigravitySwarmReadFrameResult
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  frameMimeTypeForPath,
  isInsideRealDir,
  isSafeSwarmTargetPathSyntax,
  resolveRealBrainDir,
  SWARM_MAX_FRAME_BYTES
} from './antigravity-swarm-paths'

export const NONBLOCK_READ_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)
const CONTAINED_OPEN_FLAGS = NONBLOCK_READ_FLAGS | (fsConstants.O_NOFOLLOW ?? 0)

export type ContainedOpenResult =
  | { ok: true; handle: FileHandle; realPath: string; stat: Stats }
  | { ok: false; error: 'not_found' | 'forbidden' | 'error' }

export type BoundedHandleRead =
  | { kind: 'missing' | 'too_large' | 'error' }
  | { kind: 'ok'; buffer: Buffer; mtimeMs: number; size: number; ino: number; dev: number }

export type OpenedSwarmFrame =
  | {
      ok: true
      handle: FileHandle
      realPath: string
      mimeType: AntigravitySwarmFrameMimeType
      size: number
      etag: string
    }
  | { ok: false; error: 'not_found' | 'forbidden' | 'too_large' }

function errorCodeOf(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : ''
}

function isEnoentCode(code: string): boolean {
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function sameFileIdentity(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

/** Reads up to `maxBytes` from an already-opened handle, checking regular-file and size caps. */
export async function readBoundedFromHandle(
  handle: FileHandle,
  st: Stats,
  maxBytes: number
): Promise<BoundedHandleRead> {
  if (!st.isFile()) {
    return { kind: 'missing' }
  }
  if (st.size > maxBytes) {
    return { kind: 'too_large' }
  }
  try {
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset)
      if (bytesRead <= 0) {
        break
      }
      offset += bytesRead
    }
    if (offset > maxBytes) {
      return { kind: 'too_large' }
    }
    return {
      kind: 'ok',
      buffer: buf.subarray(0, offset),
      mtimeMs: st.mtimeMs,
      size: offset,
      ino: st.ino,
      dev: st.dev
    }
  } catch (error) {
    return { kind: isEnoentCode(errorCodeOf(error)) ? 'missing' : 'error' }
  }
}

/**
 * Opens `targetPath` under `realpath(brainDir)` with `O_NONBLOCK | O_NOFOLLOW` and verifies
 * pre-open and post-open inode identity against the opened descriptor before returning it.
 */
export async function openContainedFileInBrain(
  brainDir: string,
  targetPath: string
): Promise<ContainedOpenResult> {
  const realBrain = await resolveRealBrainDir(brainDir)
  if (!realBrain) {
    return { ok: false, error: 'not_found' }
  }
  if (!targetPath) {
    return { ok: false, error: 'forbidden' }
  }
  let realTarget: string
  try {
    realTarget = await realpath(targetPath)
  } catch (error) {
    return { ok: false, error: isEnoentCode(errorCodeOf(error)) ? 'not_found' : 'forbidden' }
  }
  if (!isInsideRealDir(realBrain, realTarget)) {
    return { ok: false, error: 'forbidden' }
  }
  let preStat: Stats
  try {
    preStat = await lstat(realTarget)
  } catch (error) {
    return { ok: false, error: isEnoentCode(errorCodeOf(error)) ? 'not_found' : 'forbidden' }
  }
  if (!preStat.isFile()) {
    return { ok: false, error: 'forbidden' }
  }
  let handle: FileHandle | null = null
  try {
    handle = await open(realTarget, CONTAINED_OPEN_FLAGS)
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || !sameFileIdentity(fdStat, preStat)) {
      await handle.close().catch(() => {})
      return { ok: false, error: 'forbidden' }
    }
    const postReal = await realpath(targetPath)
    if (!isInsideRealDir(realBrain, postReal) || postReal !== realTarget) {
      await handle.close().catch(() => {})
      return { ok: false, error: 'forbidden' }
    }
    const postStat = await lstat(postReal)
    if (!postStat.isFile() || !sameFileIdentity(postStat, fdStat)) {
      await handle.close().catch(() => {})
      return { ok: false, error: 'forbidden' }
    }
    return { ok: true, handle, realPath: realTarget, stat: fdStat }
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {})
    }
    const code = errorCodeOf(error)
    if (isEnoentCode(code)) {
      return { ok: false, error: 'not_found' }
    }
    if (code === 'ELOOP' || code === 'EACCES' || code === 'EPERM') {
      return { ok: false, error: 'forbidden' }
    }
    return { ok: false, error: 'error' }
  }
}

/** Reads a bounded regular file strictly contained inside `realpath(brainDir)` via one handle. */
export async function readContainedBoundedFile(
  brainDir: string,
  targetPath: string,
  maxBytes: number
): Promise<BoundedHandleRead> {
  const opened = await openContainedFileInBrain(brainDir, targetPath)
  if (!opened.ok) {
    return { kind: opened.error === 'error' ? 'error' : 'missing' }
  }
  try {
    return await readBoundedFromHandle(opened.handle, opened.stat, maxBytes)
  } finally {
    await opened.handle.close().catch(() => {})
  }
}

function formatSwarmFrameEtag(stat: Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`
}

/**
 * Validates and opens an allowlisted screenshot frame inside `realpath(brainDir)`, returning the
 * verified handle directly so callers read bytes without reopening the path.
 */
export async function openValidatedSwarmFrame(
  brainDir: string,
  framePath: string,
  listedPaths: ReadonlySet<string>,
  maxAllowed = SWARM_MAX_FRAME_BYTES
): Promise<OpenedSwarmFrame> {
  if (!isSafeSwarmTargetPathSyntax(framePath) || !listedPaths.has(framePath)) {
    return { ok: false, error: 'forbidden' }
  }
  const mimeType = frameMimeTypeForPath(framePath)
  if (!mimeType) {
    return { ok: false, error: 'forbidden' }
  }
  const opened = await openContainedFileInBrain(brainDir, framePath)
  if (!opened.ok) {
    return { ok: false, error: opened.error === 'not_found' ? 'not_found' : 'forbidden' }
  }
  const effectiveCap = Math.min(maxAllowed, SWARM_MAX_FRAME_BYTES)
  if (opened.stat.size > effectiveCap) {
    await opened.handle.close().catch(() => {})
    return { ok: false, error: 'too_large' }
  }
  return {
    ok: true,
    handle: opened.handle,
    realPath: opened.realPath,
    mimeType,
    size: opened.stat.size,
    etag: formatSwarmFrameEtag(opened.stat)
  }
}

/** Reads a bounded base64 chunk from an already-validated frame handle and closes it. */
export async function readSwarmFrameChunk(
  opened: Extract<OpenedSwarmFrame, { ok: true }>,
  query: { offset?: number; windowBytes?: number }
): Promise<AntigravitySwarmReadFrameResult> {
  try {
    const offset = Math.max(0, Math.floor(query.offset ?? 0))
    if (offset > 0 && offset >= opened.size) {
      return { ok: false, error: 'not_found' }
    }
    const windowCap =
      query.windowBytes !== undefined && query.windowBytes > 0 ? query.windowBytes : opened.size
    const chunkLen = Math.max(0, Math.min(opened.size - offset, windowCap))
    const buf = Buffer.allocUnsafe(chunkLen)
    let readTotal = 0
    while (readTotal < chunkLen) {
      const { bytesRead } = await opened.handle.read(
        buf,
        readTotal,
        chunkLen - readTotal,
        offset + readTotal
      )
      if (bytesRead <= 0) {
        break
      }
      readTotal += bytesRead
    }
    const afterStat = await opened.handle.stat()
    if (formatSwarmFrameEtag(afterStat) !== opened.etag) {
      return { ok: false, error: 'not_found' }
    }
    return {
      ok: true,
      mimeType: opened.mimeType,
      base64: buf.subarray(0, readTotal).toString('base64'),
      byteOffset: offset,
      totalBytes: opened.size,
      complete: offset + readTotal >= opened.size,
      etag: opened.etag
    }
  } catch {
    return { ok: false, error: 'not_found' }
  } finally {
    await opened.handle.close().catch(() => {})
  }
}
