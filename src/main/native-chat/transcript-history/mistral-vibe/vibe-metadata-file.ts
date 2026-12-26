import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import {
  LOCAL_READ_OPEN_FLAGS,
  FileTooLargeError,
  readLocalFileBounded
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { isVibeSourceAccessDenied, isVibeSourceFileError } from './vibe-stored-session-error'

/** Inspect metadata without following links or blocking on a FIFO. */
export async function vibeMetadataFile(
  directory: string,
  name: string,
  limit: number,
  onDenied?: () => void
) {
  try {
    if (!(await lstat(directory)).isDirectory()) {
      return null
    }
    const path = join(directory, name)
    const stat = await lstat(path, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > limit) {
      return null
    }
    const revision = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':')
    return {
      revision,
      stat,
      async read() {
        try {
          const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
          try {
            const opened = await handle.stat({ bigint: true })
            if (
              !opened.isFile() ||
              opened.dev !== stat.dev ||
              opened.ino !== stat.ino ||
              opened.nlink !== 1n ||
              opened.ctimeNs !== stat.ctimeNs
            ) {
              return null
            }
            const bytes = await readLocalFileBounded(handle, limit, Number(opened.size))
            const after = await handle.stat({ bigint: true })
            return after.ctimeNs === opened.ctimeNs && after.nlink === 1n ? bytes : null
          } finally {
            await handle.close()
          }
        } catch (error) {
          if (isVibeSourceAccessDenied(error)) {
            onDenied?.()
          }
          if (error instanceof FileTooLargeError || isVibeSourceFileError(error)) {
            return null
          }
          throw error
        }
      }
    }
  } catch (error) {
    if (isVibeSourceAccessDenied(error)) {
      onDenied?.()
    }
    if (isVibeSourceFileError(error)) {
      return null
    }
    throw error
  }
}
