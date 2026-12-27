import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import {
  realpathAcrossWslDriveMount,
  wslUncDriveFsPath
} from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { wslMountedDrivePath } from '../../../wsl/filesystem/wsl-mounted-drive-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { FileHandle } from 'node:fs/promises'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import type {
  RuntimeFileStatLike,
  TerminalFileContentBlocks,
  TerminalFileGrant
} from './file-grants'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import { clampUtf8TextPrefix } from '../../../../shared/text/utf8-byte-limits'
import {
  LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
  MOBILE_FILE_READ_MAX_BYTES
} from '../../files/file-preview-budget'

export async function resolveTerminalArtifactPaths(
  path: string
): Promise<{ canonicalPath: string; diskPath: string }> {
  const drivePath = wslUncDriveFsPath(path)
  const wslPath = drivePath ? parseWslUncPath(path) : null
  let diskPath = path
  if (drivePath && wslPath) {
    // A distro can use an ordinary Linux directory at /mnt/c.
    const mountedPath = await wslMountedDrivePath(wslPath.linuxPath, wslPath.distro)
    if (
      mountedPath &&
      mountedPath.charAt(0).toUpperCase() === drivePath.charAt(0).toUpperCase() &&
      mountedPath.slice(1) === drivePath.slice(1)
    ) {
      diskPath = drivePath
    }
  }
  try {
    const canonicalPath = await (diskPath === path
      ? realpath(path)
      : realpathAcrossWslDriveMount(path))
    return { canonicalPath, diskPath }
  } catch (error) {
    if (drivePath) {
      throw error
    }
    return { canonicalPath: path, diskPath }
  }
}

export async function canonicalPathForArtifactComparison(path: string): Promise<string> {
  return (await resolveTerminalArtifactPaths(path)).canonicalPath
}

export async function readFileHandleBufferBounded(
  handle: FileHandle,
  limit: number
): Promise<Buffer> {
  const buffer = Buffer.alloc(limit)
  const { bytesRead } = await handle.read(buffer, 0, limit, 0)
  return buffer.subarray(0, bytesRead)
}

export const TERMINAL_ARTIFACT_CONTENT_BLOCK_BYTES = 64 * 1024

/** A whole number of blocks; hashing one slice twice stays within a few ms. */
const HASH_SLICE_BYTES = 16 * TERMINAL_ARTIFACT_CONTENT_BLOCK_BYTES

/** The whole-file digest, plus per-block ones so a page is checked without re-hashing the file. */
export async function hashTerminalArtifactContent(
  buffer: Buffer
): Promise<{ contentDigest: string; contentBlocks: TerminalFileContentBlocks }> {
  const whole = createHash('sha256')
  const digests: string[] = []
  for (let start = 0; start < buffer.byteLength; start += TERMINAL_ARTIFACT_CONTENT_BLOCK_BYTES) {
    if (start > 0 && start % HASH_SLICE_BYTES === 0) {
      await yieldToEventLoop()
    }
    const block = buffer.subarray(start, start + TERMINAL_ARTIFACT_CONTENT_BLOCK_BYTES)
    whole.update(block)
    digests.push(terminalArtifactContentDigest(block))
  }
  return {
    contentDigest: whole.digest('hex'),
    contentBlocks: { byteLength: buffer.byteLength, digests }
  }
}

/** Pin all returnable bytes; size-rejected files need no digest. Binary is null where unread. */
export async function localTerminalArtifactContentDigest(
  handle: FileHandle,
  size: number
): Promise<{
  contentDigest: string | null
  contentBlocks: TerminalFileContentBlocks | null
  binary: boolean | null
}> {
  if (size > LOCAL_PREVIEWABLE_BINARY_MAX_BYTES) {
    return { contentDigest: null, contentBlocks: null, binary: null }
  }
  // Why: hover probes mint grants for any path, so read only the file; procfs reports size 0 for real content.
  const buffer = await readFileHandleBufferBounded(
    handle,
    size === 0 ? LOCAL_PREVIEWABLE_BINARY_MAX_BYTES + 1 : size + 1
  )
  return {
    ...(await hashTerminalArtifactContent(buffer)),
    binary: isBinaryBuffer(buffer)
  }
}

export function terminalArtifactContentDigest(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

/** Callers size-check first, so this compares the entire granted file. */
export function assertTerminalArtifactContentUnchanged(
  grant: Pick<TerminalFileGrant, 'contentDigest'>,
  buffer: Buffer
): void {
  if (
    grant.contentDigest !== null &&
    grant.contentDigest !== terminalArtifactContentDigest(buffer)
  ) {
    throw new Error('terminal_file_grant_stale')
  }
}

// Host-local: grants never leave this process. ctime catches rewrites that keep size and mtime, which utimes can reset but ctime cannot.
export function terminalFileStatIdentity(stats: RuntimeFileStatLike): string | null {
  const dev = typeof stats.dev === 'number' ? stats.dev : null
  const ino = typeof stats.ino === 'number' ? stats.ino : null
  const nlink = typeof stats.nlink === 'number' ? stats.nlink : null
  const size = typeof stats.size === 'number' ? stats.size : null
  const mtimeMs =
    typeof stats.mtimeMs === 'number'
      ? stats.mtimeMs
      : typeof stats.mtime === 'number'
        ? stats.mtime
        : null
  const ctimeMs = typeof stats.ctimeMs === 'number' ? stats.ctimeMs : 'unknown'
  if (dev !== null && ino !== null && size !== null && mtimeMs !== null) {
    return `${dev}:${ino}:${nlink ?? 'unknown'}:${size}:${mtimeMs}:${ctimeMs}`
  }
  if (size !== null && mtimeMs !== null) {
    return `${size}:${mtimeMs}:${ctimeMs}`
  }
  return null
}

export function assertTerminalFileGrantFresh(
  grant: TerminalFileGrant,
  stats: RuntimeFileStatLike
): void {
  const nextIdentity = terminalFileStatIdentity(stats)
  if (grant.statIdentity !== null && nextIdentity !== null && grant.statIdentity !== nextIdentity) {
    throw new Error('terminal_file_grant_stale')
  }
}

export function truncateMobileFilePreview(content: string): {
  content: string
  truncated: boolean
  byteLength: number
} {
  const buffer = Buffer.from(content, 'utf8')
  if (buffer.byteLength <= MOBILE_FILE_READ_MAX_BYTES) {
    return { content, truncated: false, byteLength: buffer.byteLength }
  }
  return {
    content: clampUtf8TextPrefix(content, MOBILE_FILE_READ_MAX_BYTES),
    truncated: true,
    byteLength: buffer.byteLength
  }
}
