import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'

// Config files are small; anything larger keeps the cheaper file-identity stamp.
export const MAX_HASHED_CONFIG_BYTES = 1024 * 1024

/** Content stamp of a config-like file; `undefined` when the path does not exist. */
export async function hashedFileStamp(
  path: string,
  onBytes?: (bytes: Buffer) => void
): Promise<unknown> {
  try {
    const target = await realpath(path)
    const opened = await openLocalRegularFile(target).catch(() => null)
    if (!opened) {
      const info = await stat(target)
      return [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    }
    const { handle, stats: info } = opened
    const identity = [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    try {
      if (info.size > MAX_HASHED_CONFIG_BYTES) {
        return identity
      }
      // A launch may atomically rewrite settings with identical bytes; a new inode or time with the
      // same bytes must not look like a change, or every probe would expire its own listing.
      const bytes = await readLocalFileBounded(handle, MAX_HASHED_CONFIG_BYTES, info.size)
      onBytes?.(bytes)
      const digest = createHash('sha256').update(bytes).digest('hex')
      return ['sha256', digest]
    } catch {
      // A config that grew past the cap or cannot be read (e.g. Windows EBUSY) keeps the identity stamp.
      return identity
    } finally {
      await handle.close().catch(() => undefined)
    }
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return undefined
    }
    return [path, 'unknown']
  }
}
