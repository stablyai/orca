// Symlink-safe, size-bounded avatar image discovery and identity-bound reading inside a verified root folder.
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import type { GeneratedAvatarImage } from '../../shared/avatar-generation/avatar-generation-contract'
import { MAX_BOT_AVATAR_SOURCE_BYTES } from '../../shared/bot-avatar'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

export const FS_TIMESTAMP_SLACK_MS = 2_000

export type FileIdentity = {
  dev: number
  ino: number
}

export type ResolvedAvatarImage = {
  path: string
  rootDir: string
  expectedFile?: FileIdentity
  minTimestampMs?: number
}

/** Pure lexical containment for paths already canonicalized via `realpath`. */
export function isStrictDescendant(baseRealPath: string, candidateRealPath: string): boolean {
  return (
    isPathInsideOrEqual(baseRealPath, candidateRealPath) &&
    normalizeRuntimePathForComparison(candidateRealPath) !==
      normalizeRuntimePathForComparison(baseRealPath)
  )
}

/** Pure lexical direct-child check for paths already canonicalized via `realpath`. */
export function isDirectChildInRoot(parentRealPath: string, candidateRealPath: string): boolean {
  return (
    isStrictDescendant(parentRealPath, candidateRealPath) &&
    normalizeRuntimePathForComparison(dirname(candidateRealPath)) ===
      normalizeRuntimePathForComparison(parentRealPath)
  )
}

export function createdAtOrAfterSnapshot(
  stats: { birthtimeMs: number; mtimeMs: number },
  startedAtMs: number
): boolean {
  const stamp = stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs
  return stamp >= startedAtMs - FS_TIMESTAMP_SLACK_MS
}

/** Lists direct-child regular image files strictly inside `realDir`, newest first, skipping symlinks and oversized files. */
export async function containedAvatarImagesIn(
  realDir: string,
  minTimestampMs?: number
): Promise<ResolvedAvatarImage[]> {
  let names: string[]
  try {
    names = await readdir(realDir)
  } catch {
    return []
  }
  const images = names.filter((name) => IMAGE_MIME_TYPES[extname(name).toLowerCase()])
  const found: (ResolvedAvatarImage & { mtime: number })[] = []
  for (const name of images) {
    const candidate = join(realDir, name)
    const entryStat = await lstat(candidate).catch(() => null)
    if (
      !entryStat?.isFile() ||
      entryStat.size === 0 ||
      entryStat.size > MAX_BOT_AVATAR_SOURCE_BYTES ||
      (minTimestampMs !== undefined && !createdAtOrAfterSnapshot(entryStat, minTimestampMs))
    ) {
      continue
    }
    const realFile = await realpath(candidate).catch(() => null)
    if (!realFile || !isDirectChildInRoot(realDir, realFile)) {
      continue
    }
    const afterStat = await lstat(realFile).catch(() => null)
    if (
      !afterStat?.isFile() ||
      (entryStat.ino !== 0 && (afterStat.dev !== entryStat.dev || afterStat.ino !== entryStat.ino))
    ) {
      continue
    }
    found.push({
      path: realFile,
      rootDir: realDir,
      expectedFile: { dev: afterStat.dev, ino: afterStat.ino },
      minTimestampMs,
      mtime: afterStat.mtimeMs
    })
  }
  found.sort((a, b) => b.mtime - a.mtime)
  return found
}

/** Verifies `directory` is a real directory before scanning it for contained images. */
export async function containedAvatarImagesInDirectory(
  directory: string
): Promise<ResolvedAvatarImage[]> {
  const dirStat = await lstat(directory).catch(() => null)
  if (!dirStat?.isDirectory()) {
    return []
  }
  const realDir = await realpath(directory).catch(() => null)
  return realDir ? containedAvatarImagesIn(realDir) : []
}

async function readBoundedFile(handle: FileHandle, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let total = 0
  const chunkSize = Math.min(64 * 1024, maxBytes + 1)
  const scratch = Buffer.allocUnsafe(chunkSize)
  for (;;) {
    const remaining = maxBytes + 1 - total
    const { bytesRead } = await handle.read(scratch, 0, Math.min(chunkSize, remaining), null)
    if (bytesRead === 0) {
      break
    }
    total += bytesRead
    if (total > maxBytes) {
      return null
    }
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)))
  }
  return total > 0 ? Buffer.concat(chunks, total) : null
}

/** Reads an image with `O_NOFOLLOW`, `fstat` identity binding to discovery, post-open authorization check, and a hard byte cap. */
export async function readContainedAvatarImage(
  resolved: ResolvedAvatarImage,
  verifyStillAuthorized?: () => Promise<boolean>
): Promise<GeneratedAvatarImage | null> {
  const mimeType = IMAGE_MIME_TYPES[extname(resolved.path).toLowerCase()]
  if (!mimeType) {
    return null
  }
  const preOpenStat = await lstat(resolved.path).catch(() => null)
  if (!preOpenStat?.isFile()) {
    return null
  }
  const realFile = await realpath(resolved.path).catch(() => null)
  if (!realFile || !isStrictDescendant(resolved.rootDir, realFile)) {
    return null
  }
  const handle = await open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || fdStat.size === 0 || fdStat.size > MAX_BOT_AVATAR_SOURCE_BYTES) {
      return null
    }
    if (
      preOpenStat.ino !== 0 &&
      (fdStat.dev !== preOpenStat.dev || fdStat.ino !== preOpenStat.ino)
    ) {
      return null
    }
    if (
      resolved.expectedFile &&
      resolved.expectedFile.ino !== 0 &&
      (fdStat.dev !== resolved.expectedFile.dev || fdStat.ino !== resolved.expectedFile.ino)
    ) {
      return null
    }
    if (
      resolved.minTimestampMs !== undefined &&
      !createdAtOrAfterSnapshot(fdStat, resolved.minTimestampMs)
    ) {
      return null
    }
    if (verifyStillAuthorized && !(await verifyStillAuthorized())) {
      return null
    }
    const postOpenStat = await lstat(realFile).catch(() => null)
    if (
      !postOpenStat?.isFile() ||
      (fdStat.ino !== 0 && (postOpenStat.dev !== fdStat.dev || postOpenStat.ino !== fdStat.ino))
    ) {
      return null
    }
    const buffer = await readBoundedFile(handle, MAX_BOT_AVATAR_SOURCE_BYTES)
    return buffer ? { mimeType, base64: buffer.toString('base64') } : null
  } finally {
    await handle.close()
  }
}
