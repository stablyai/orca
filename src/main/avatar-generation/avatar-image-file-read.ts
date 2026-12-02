// Symlink-safe, size-bounded avatar image discovery and reading inside a verified root folder.
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import type { GeneratedAvatarImage } from '../../shared/avatar-generation/avatar-generation-contract'
import { MAX_BOT_AVATAR_SOURCE_BYTES } from '../../shared/bot-avatar'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isDescendantOrEqual } from '../filesystem/local-file-io/filesystem-path-containment'

export function isStrictDescendant(baseRealPath: string, candidateRealPath: string): boolean {
  return (
    isDescendantOrEqual(candidateRealPath, baseRealPath) &&
    normalizeRuntimePathForComparison(candidateRealPath) !==
      normalizeRuntimePathForComparison(baseRealPath)
  )
}

export function isDirectChildInRoot(parentRealPath: string, candidateRealPath: string): boolean {
  return (
    isStrictDescendant(parentRealPath, candidateRealPath) &&
    normalizeRuntimePathForComparison(dirname(candidateRealPath)) ===
      normalizeRuntimePathForComparison(parentRealPath)
  )
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

export type ResolvedAvatarImage = {
  path: string
  rootDir: string
}

/** Finds the newest direct-child regular image file strictly inside `realDir`, skipping symlinks. */
export async function newestContainedAvatarImageIn(
  realDir: string
): Promise<ResolvedAvatarImage | null> {
  let names: string[]
  try {
    names = await readdir(realDir)
  } catch {
    return null
  }
  const images = names.filter((name) => IMAGE_MIME_TYPES[extname(name).toLowerCase()])
  let newest: { path: string; mtime: number } | null = null
  for (const name of images) {
    const candidate = join(realDir, name)
    const entryStat = await lstat(candidate).catch(() => null)
    if (!entryStat || !entryStat.isFile()) {
      continue
    }
    const realFile = await realpath(candidate).catch(() => null)
    if (!realFile || !isDirectChildInRoot(realDir, realFile)) {
      continue
    }
    if (!newest || entryStat.mtimeMs > newest.mtime) {
      newest = { path: realFile, mtime: entryStat.mtimeMs }
    }
  }
  return newest ? { path: newest.path, rootDir: realDir } : null
}

/** Verifies `directory` is a real directory before scanning it for a contained image. */
export async function newestContainedAvatarImageInDirectory(
  directory: string
): Promise<ResolvedAvatarImage | null> {
  const dirStat = await lstat(directory).catch(() => null)
  if (!dirStat?.isDirectory()) {
    return null
  }
  const realDir = await realpath(directory).catch(() => null)
  return realDir ? newestContainedAvatarImageIn(realDir) : null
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

/** Reads an image with `O_NOFOLLOW`, `fstat` identity verification, and a hard byte cap. */
export async function readContainedAvatarImage(
  resolved: ResolvedAvatarImage
): Promise<GeneratedAvatarImage | null> {
  const mimeType = IMAGE_MIME_TYPES[extname(resolved.path).toLowerCase()]
  if (!mimeType) {
    return null
  }
  const entryStat = await lstat(resolved.path).catch(() => null)
  if (!entryStat || !entryStat.isFile()) {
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
    if (entryStat.ino !== 0 && (fdStat.dev !== entryStat.dev || fdStat.ino !== entryStat.ino)) {
      return null
    }
    const buffer = await readBoundedFile(handle, MAX_BOT_AVATAR_SOURCE_BYTES)
    return buffer ? { mimeType, base64: buffer.toString('base64') } : null
  } finally {
    await handle.close()
  }
}
