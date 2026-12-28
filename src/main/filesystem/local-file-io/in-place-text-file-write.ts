import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { open, stat, statfs, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  FILE_WRITE_OK,
  type FileWriteResult
} from '#shared/file-write/file-write-disk-precondition'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { lstat, rm } from '../asar-transparent-fs'
import { fileStatSignature } from '../file-stat-signature'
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

/** Stat signatures of the compared file; `path` differs from `opened` only on a mount that reports the two differently. */
export type TextFileVersion = { opened: string; path: string }

// A rename can leave the read handle pointing at a file the path no longer names.
export async function textWriteConflict(
  filePath: string,
  version: TextFileVersion | null
): Promise<Extract<FileWriteResult, { ok: false }> | undefined> {
  try {
    const current = fileStatSignature(await stat(filePath, { bigint: true }))
    return current === version?.path ? undefined : { ok: false, diskConflict: 'changed' }
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return version === null ? undefined : { ok: false, diskConflict: 'missing' }
    }
    throw error
  }
}

/** Keeps links, owner and mode. Undefined when a plain write is needed, `restored` when it needs a new compare first. */
async function replaceTextInPlace(
  filePath: string,
  bytes: Buffer,
  version?: TextFileVersion
): Promise<FileWriteResult | 'restored' | undefined> {
  let handle: FileHandle
  try {
    handle = await open(filePath, constants.O_RDWR)
  } catch {
    return undefined
  }
  let inPlace = false
  try {
    const stats = await handle.stat({ bigint: true })
    if (version !== undefined && fileStatSignature(stats) !== version.opened) {
      return { ok: false, diskConflict: 'changed' }
    }
    const size = Number(stats.size)
    let oldText: Buffer = Buffer.alloc(0)
    let phase: 'read' | 'write' | 'truncate' | 'shortened' = 'read'
    try {
      oldText = await readFileHandleBytes(handle, 0, Math.min(size, bytes.length))
      const nearlyFull = size !== bytes.length && (await isNearlyFull(filePath, bytes.length))
      if (version !== undefined) {
        const conflict = await textWriteConflict(filePath, version)
        if (conflict) {
          return conflict
        }
      }
      phase = 'write'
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
      if (size > bytes.length) {
        // Any wait here lets file watchers read the new text with the old end.
        if (nearlyFull) {
          await flush(handle)
        }
        phase = 'truncate'
        await handle.truncate(bytes.length)
        phase = 'shortened'
      }
      // Until this, a power loss could keep the new bytes with the old length.
      await flush(handle)
      inPlace = true
      return FILE_WRITE_OK
    } catch (error) {
      if (phase === 'shortened') {
        throw error
      }
      const started = phase !== 'read'
      const intact = !started || (await restoreOldText(handle, oldText, size, bytes.length))
      const code = errnoCodeOrUnknown(error)
      // A retry can empty the file and then fail again. Empty files still need the whole-file fallback.
      const deniedWrite =
        phase === 'write' && oldText.length > 0 && (code === 'EPERM' || code === 'EACCES')
      if (!intact || deniedWrite || !NO_IN_PLACE_WRITES.has(code)) {
        throw error
      }
      // The restored prefix cannot prove the untouched tail, and coarse timestamps can hide an edit there.
      return started && version !== undefined ? 'restored' : undefined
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

// Bun's writeFile can report success with the old tail still present when shrinking fails.
async function writeWholeText(filePath: string, bytes: Buffer): Promise<void> {
  const handle = await open(filePath, 'w')
  try {
    await handle.writeFile(bytes)
  } finally {
    await handle.close()
  }
}

/** Saves without emptying the file first, so a save that fails keeps the old text. */
export async function writeTextFile(filePath: string, content: string): Promise<void> {
  const bytes = Buffer.from(content, 'utf-8')
  if (!(await replaceTextInPlace(filePath, bytes)) && !(await createTextFile(filePath, bytes))) {
    await writeWholeText(filePath, bytes)
  }
}

/** A dead link whose target folder is gone can't be written through; rename over the link itself, as the binary save does. */
async function replaceDeadLinkText(filePath: string, bytes: Buffer, mode?: number): Promise<void> {
  // Not derived from the basename: a valid long name plus a suffix can exceed NAME_MAX.
  const tempPath = join(dirname(filePath), `.orca-save-${randomUUID()}`)
  try {
    if (!(await createTextFile(tempPath, bytes, mode))) {
      throw new Error(`Text file staging path already exists: ${tempPath}`)
    }
    await renameFileWithWindowsRetryAsync(tempPath, filePath)
  } finally {
    await rm(tempPath, { force: true }).catch(() => {})
  }
}

/** `writeTextFile` for the file `version` names, null for a missing one. After `restored`, compare again and pass `plain`. */
export async function writeTextFileVersion(
  filePath: string,
  content: string,
  version: TextFileVersion | null,
  { createMode, plain }: { createMode?: number; plain: boolean }
): Promise<FileWriteResult | 'restored'> {
  const bytes = Buffer.from(content, 'utf-8')
  if (version === null) {
    if (await createTextFile(filePath, bytes, createMode)) {
      return FILE_WRITE_OK
    }
  } else if (!plain) {
    const result = await replaceTextInPlace(filePath, bytes, version)
    if (result) {
      return result
    }
  }
  const conflict = await textWriteConflict(filePath, version)
  if (conflict) {
    return conflict
  }
  try {
    await writeWholeText(filePath, bytes)
  } catch (error) {
    if (version !== null || !isDefinitiveAbsence(error)) {
      throw error
    }
    await replaceDeadLinkText(filePath, bytes, createMode)
  }
  return FILE_WRITE_OK
}
