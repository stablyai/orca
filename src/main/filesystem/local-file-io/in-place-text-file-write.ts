import { constants, type Stats } from 'node:fs'
import { open, statfs, type FileHandle } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { lstat, rm } from '../asar-transparent-fs'
import { isSameIdentity } from './filesystem-path-containment'
import { readFileHandleBytes } from './local-regular-file-read'

/** Creates the whole file or none, with `mode` past the umask; false when the path exists. */
async function createTextFile(filePath: string, bytes: Buffer, mode?: number): Promise<boolean> {
  let handle: FileHandle
  try {
    // From its first byte the file is no wider than `mode`.
    handle = await open(filePath, 'wx', mode)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false
    }
    throw error
  }
  let created: Stats | undefined
  try {
    created = await handle.stat()
    await handle.writeFile(bytes)
    if (mode !== undefined) {
      // A filesystem without modes still keeps the restored text.
      await handle.chmod(mode).catch(() => {})
    }
    await handle.close()
  } catch (error) {
    await handle.close().catch(() => {})
    // A partial file would refuse the next save as changed on disk.
    const current = await lstat(filePath).catch(() => null)
    // Another program may have put its own file here meanwhile.
    if (created && current && isSameIdentity(created, current)) {
      await rm(filePath, { force: true }).catch(() => {})
    }
    throw error
  }
  return true
}

async function writeRange(
  handle: FileHandle,
  bytes: Buffer,
  from: number,
  to: number
): Promise<void> {
  let position = from
  while (position < to) {
    const { bytesWritten } = await handle.write(bytes, position, to - position, position)
    if (bytesWritten === 0) {
      throw new Error('Text file write made no progress')
    }
    position += bytesWritten
  }
}

// What a mount answers when it takes only whole-file writes; Windows reports an unsupported call as EISDIR.
const NO_IN_PLACE_WRITES = new Set([
  'EACCES',
  'EINVAL',
  'EISDIR',
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EPERM',
  'ESPIPE'
])

async function flush(handle: FileHandle): Promise<void> {
  try {
    await handle.sync()
  } catch (error) {
    if (!NO_IN_PLACE_WRITES.has(errnoCodeOrUnknown(error))) {
      throw error
    }
  }
}

// A full APFS disk can still report almost 40 MB free.
const FREE_SPACE_MARGIN_BYTES = 128 * 1024 * 1024

/** A disk that copies on write can take overwritten text and refuse it only at the flush. */
async function isNearlyFull(filePath: string, byteLength: number): Promise<boolean> {
  try {
    const { bavail, bsize } = await statfs(filePath)
    return bavail * bsize < byteLength + FREE_SPACE_MARGIN_BYTES
  } catch {
    return false
  }
}

/** Keeps links, owner and mode. False when the file is missing, or intact on a mount that needs a plain write. */
async function replaceTextInPlace(filePath: string, bytes: Buffer): Promise<boolean> {
  let handle: FileHandle
  try {
    handle = await open(filePath, constants.O_RDWR)
  } catch {
    return false
  }
  let inPlace = false
  try {
    const { size } = await handle.stat()
    let oldText: Buffer = Buffer.alloc(0)
    let writing = false
    let shortened = false
    try {
      oldText = await readFileHandleBytes(handle, 0, Math.min(size, bytes.length))
      const nearlyFull = size !== bytes.length && (await isNearlyFull(filePath, bytes.length))
      writing = true
      if (nearlyFull && bytes.length > size) {
        // APFS can refuse to shrink a grown file, so the old part must be on disk before it grows.
        await writeRange(handle, bytes, 0, oldText.length)
        await flush(handle)
        await writeRange(handle, bytes, oldText.length, bytes.length)
      } else {
        // The part most likely to hit a full disk goes before the old text is touched.
        await writeRange(handle, bytes, oldText.length, bytes.length)
        await writeRange(handle, bytes, 0, oldText.length)
      }
      writing = false
      if (size > bytes.length) {
        // Any wait here lets file watchers read the new text with the old end.
        if (nearlyFull) {
          await flush(handle)
        }
        await handle.truncate(bytes.length)
        shortened = true
      }
      // Until this, a power loss could keep the new bytes with the old length.
      await flush(handle)
      inPlace = true
      return true
    } catch (error) {
      if (shortened) {
        throw error
      }
      const intact = await restoreOldText(handle, oldText, size, bytes.length)
      const code = errnoCodeOrUnknown(error)
      // A file can allow truncation but refuse every write, including the retry.
      const denied = writing && (code === 'EPERM' || code === 'EACCES')
      if (intact && !denied && NO_IN_PLACE_WRITES.has(code)) {
        return false
      }
      throw error
    }
  } finally {
    const closed = handle.close()
    // A mount that refused the write can refuse the close too; the plain write must still run.
    await (inPlace ? closed : closed.catch(() => {}))
  }
}

/** False when the disk refuses the old text, so nothing may empty the file. */
async function restoreOldText(
  handle: FileHandle,
  oldText: Buffer,
  size: number,
  newSize: number
): Promise<boolean> {
  // APFS can refuse a write and still change the text, so only reading it tells.
  const hasOldText = async (): Promise<boolean> =>
    (await readFileHandleBytes(handle, 0, oldText.length)).equals(oldText)
  try {
    if (!(await hasOldText())) {
      await writeRange(handle, oldText, 0, oldText.length).catch(() => {})
    }
    if (newSize > size && (await handle.stat()).size > size) {
      await handle.truncate(size)
    }
    return await hasOldText()
  } catch {
    return false
  }
}

/** Saves without emptying the file first, so a save that fails keeps the old text. */
export async function writeTextFile(
  filePath: string,
  content: string,
  createMode?: number
): Promise<void> {
  const bytes = Buffer.from(content, 'utf-8')
  if (
    !(await replaceTextInPlace(filePath, bytes)) &&
    !(await createTextFile(filePath, bytes, createMode))
  ) {
    // Bun's writeFile can report success with the old tail still present when shrinking fails.
    const handle = await open(filePath, 'w')
    try {
      await handle.writeFile(bytes)
    } finally {
      await handle.close()
    }
  }
}
