// Contained regular-file reader for bot preset bundles.
// Verifies every ancestor directory and binds reads directly to an O_NOFOLLOW file handle.
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { isSafePresetRelativePath } from '#shared/bots/bot-trusted-app'

export class BotPresetError extends Error {
  constructor(
    readonly code: 'bot_preset_invalid' | 'bot_preset_digest_mismatch',
    message: string
  ) {
    super(message)
    this.name = 'BotPresetError'
  }
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = relative(rootRealPath, candidateRealPath)
  return (
    Boolean(rel) &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !rel.startsWith(sep) &&
    !rel.includes(':')
  )
}

async function assertContainedAncestors(
  rootRealPath: string,
  segments: readonly string[],
  relPosixPath: string
): Promise<void> {
  let current = rootRealPath
  for (let i = 0; i < segments.length - 1; i += 1) {
    current = join(current, segments[i]!)
    let dirStat
    try {
      dirStat = await lstat(current)
    } catch {
      throw new BotPresetError('bot_preset_invalid', `Missing preset file: "${relPosixPath}".`)
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset path "${relPosixPath}" traverses a symlink or non-directory.`
      )
    }
    const resolvedDir = await realpath(current).catch(() => null)
    if (!resolvedDir || !isInsideRoot(rootRealPath, resolvedDir)) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset entry "${relPosixPath}" escapes the preset directory.`
      )
    }
  }
}

/** Opens and reads a regular non-symlink file strictly contained inside `rootRealPath` from the validated handle. */
export async function readContainedRegularFile(
  rootRealPath: string,
  relPosixPath: string,
  maxBytes: number
): Promise<Buffer> {
  if (!isSafePresetRelativePath(relPosixPath)) {
    throw new BotPresetError('bot_preset_invalid', `Unsafe preset path: "${relPosixPath}".`)
  }
  const segments = relPosixPath.split('/')
  await assertContainedAncestors(rootRealPath, segments, relPosixPath)
  const fullPath = join(rootRealPath, ...segments)
  let preStat
  try {
    preStat = await lstat(fullPath)
  } catch {
    throw new BotPresetError('bot_preset_invalid', `Missing preset file: "${relPosixPath}".`)
  }
  if (preStat.isSymbolicLink() || !preStat.isFile()) {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset entry "${relPosixPath}" must be a regular file (symlinks and special files are not allowed).`
    )
  }
  // O_NONBLOCK prevents a race-swapped FIFO from blocking a libuv threadpool worker on open().
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  let handle
  try {
    handle = await open(fullPath, openFlags)
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
    if (code === 'ELOOP') {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset entry "${relPosixPath}" must be a regular file (symlinks are not allowed).`
      )
    }
    throw new BotPresetError('bot_preset_invalid', `Missing preset file: "${relPosixPath}".`)
  }
  try {
    const fdStat = await handle.stat({ bigint: true })
    if (!fdStat.isFile()) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset entry "${relPosixPath}" must be a regular file.`
      )
    }
    const pathStat = await lstat(fullPath, { bigint: true }).catch(() => null)
    const resolved = await realpath(fullPath).catch(() => null)
    if (
      !pathStat ||
      pathStat.isSymbolicLink() ||
      !resolved ||
      !isInsideRoot(rootRealPath, resolved) ||
      pathStat.dev !== fdStat.dev ||
      pathStat.ino !== fdStat.ino
    ) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset entry "${relPosixPath}" must be a regular file contained in the preset directory.`
      )
    }
    if (fdStat.size <= 0n || fdStat.size > BigInt(maxBytes)) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset file "${relPosixPath}" is empty or exceeds size limit (${maxBytes} bytes).`
      )
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let total = 0
    while (total < buf.byteLength) {
      const { bytesRead } = await handle.read(buf, total, buf.byteLength - total, null)
      if (bytesRead === 0) {
        break
      }
      total += bytesRead
    }
    if (total <= 0 || total > maxBytes) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset file "${relPosixPath}" is empty or exceeds size limit (${maxBytes} bytes).`
      )
    }
    return buf.subarray(0, total)
  } finally {
    await handle.close()
  }
}
