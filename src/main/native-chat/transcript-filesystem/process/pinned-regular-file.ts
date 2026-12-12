import { constants } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'

export const NOT_PINNED_REGULAR_FILE = 'ERR_ORCA_NOT_PINNED_REGULAR_FILE'

function notPinnedRegularFileError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error('Not a singly linked regular file'), {
    code: NOT_PINNED_REGULAR_FILE,
    path
  })
}

// Windows has neither flag; the identity comparison below still applies there.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)

/** Opens the file lstat saw: a link, or one swapped in before the open, is refused, not followed. */
export async function openPinnedRegularFile(path: string): Promise<FileHandle> {
  const seen = await lstat(path)
  if (!seen.isFile() || seen.nlink !== 1) {
    throw notPinnedRegularFileError(path)
  }
  const handle = await open(path, OPEN_FLAGS).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ELOOP' ? notPinnedRegularFileError(path) : error
  })
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.dev !== seen.dev ||
      opened.ino !== seen.ino ||
      opened.nlink !== 1
    ) {
      throw notPinnedRegularFileError(path)
    }
    return handle
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}
