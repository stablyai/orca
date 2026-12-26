import { constants, type Stats } from 'node:fs'
import { open, statfs, writeFile, type FileHandle } from 'node:fs/promises'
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

async function writeSomeAt(
  handle: FileHandle,
  bytes: Buffer,
  from: number,
  to: number
): Promise<number> {
  const { bytesWritten } = await handle.write(bytes, from, to - from, from)
  if (bytesWritten === 0) {
    throw new Error('Text file write made no progress')
  }
  return bytesWritten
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

// A full disk can still report a little free space.
const FREE_SPACE_MARGIN_BYTES = 16 * 1024 * 1024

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
    let added = 0
    let replaced = 0
    let shortened = false
    try {
      oldText = await readFileHandleBytes(handle, 0, Math.min(size, bytes.length))
      // The part most likely to hit a full disk goes before the old text is touched.
      while (oldText.length + added < bytes.length) {
        added += await writeSomeAt(handle, bytes, oldText.length + added, bytes.length)
      }
      const flushesFirst = size > bytes.length && (await isNearlyFull(filePath, bytes.length))
      while (replaced < oldText.length) {
        replaced += await writeSomeAt(handle, bytes, replaced, oldText.length)
      }
      if (size > bytes.length) {
        // Any wait here lets file watchers read the new text with the old end.
        if (flushesFirst) {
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
      const intact = await restoreOldText(handle, oldText.subarray(0, replaced), added, size)
      if (intact && NO_IN_PLACE_WRITES.has(errnoCodeOrUnknown(error))) {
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
  replacedText: Buffer,
  added: number,
  size: number
): Promise<boolean> {
  try {
    let restored = 0
    while (restored < replacedText.length) {
      restored += await writeSomeAt(handle, replacedText, restored, replacedText.length)
    }
    if (added > 0) {
      await handle.truncate(size)
    }
    return true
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
    await writeFile(filePath, bytes)
  }
}
