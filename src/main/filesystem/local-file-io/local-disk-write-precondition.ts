import { isUtf8 } from 'node:buffer'
import {
  diskBaselineSignatureLength,
  utf8ByteSizeCanDecodeToLength
} from '../../../shared/file-write/disk-baseline-signature'
import {
  compareDiskWritePrecondition,
  FILE_WRITE_OK,
  FILE_WRITE_UNCHANGED,
  type FileWriteDiskComparison,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../shared/file-write/file-write-disk-precondition'
import { constants, type Stats } from 'node:fs'
import { open, readlink, realpath, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { lstat, rm } from '../asar-transparent-fs'
import { serializedParentDirectoryKey } from '../destination-serialized-local-rename'
import { ensureDirectory } from '../ensure-directory'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isSameIdentity } from './filesystem-path-containment'
import {
  assertLocalWriteTargetIsRegularFile,
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from './local-regular-file-read'
import { isBinaryBuffer } from '../../../shared/file-preview/binary-buffer'
import { diskSignatureOfUtf8 } from './utf8-disk-signature'

/** Reads the file the writer is about to replace and reports why it no longer matches the baseline. */
export async function checkLocalDiskWritePrecondition(
  filePath: string,
  precondition: FileWriteDiskPrecondition,
  content: string
): Promise<FileWriteDiskComparison> {
  let opened: Awaited<ReturnType<typeof openLocalRegularFile>>
  try {
    opened = await openLocalRegularFile(filePath)
  } catch (error) {
    // Error messages contain user paths that can spell arbitrary error codes.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return compareDiskWritePrecondition(precondition, null, content)
    }
    throw error
  }
  const { handle, stats } = opened
  try {
    const written = Buffer.from(content, 'utf8')
    const expectedLength = diskBaselineSignatureLength(precondition.expectedSignature)
    // Impossible decoded lengths reject before reading large files.
    const baselineFits =
      expectedLength !== null && utf8ByteSizeCanDecodeToLength(stats.size, expectedLength)
    if (!baselineFits && stats.size !== written.length) {
      return 'changed'
    }
    let buffer: Buffer
    try {
      buffer = await readLocalFileBounded(
        handle,
        Math.max(baselineFits ? expectedLength * 3 : 0, written.length),
        stats.size
      )
    } catch (error) {
      // Growth past the bounded read proves neither baseline nor save can match.
      if (error instanceof FileTooLargeError) {
        return 'changed'
      }
      throw error
    }
    if (buffer.equals(written)) {
      return 'identical'
    }
    if (!baselineFits || (await diskSignatureOfUtf8(buffer)) !== precondition.expectedSignature) {
      return 'changed'
    }
    // UTF-16 without a BOM can pass UTF-8 validation while containing NUL bytes.
    return precondition.requireLosslessUtf8 && (!isUtf8(buffer) || isBinaryBuffer(buffer))
      ? 'not-utf8'
      : null
  } finally {
    await handle.close()
  }
}

const editorWritesByPath = new Map<string, Promise<void>>()
const editorWritesByInode = new Map<string, Promise<void>>()

// Match Linux's symlink-hop limit.
const MAX_SYMLINK_HOPS = 40

/** Follow dangling-target chains without realpath; loops cannot share a proven write lock. */
export async function followLocalFileSymlinks(filePath: string): Promise<string | null> {
  let current = filePath
  for (let hop = 0; hop <= MAX_SYMLINK_HOPS; hop += 1) {
    let target: string
    try {
      target = await readlink(current)
    } catch {
      return current
    }
    // Relative link targets resolve against the link's real parent.
    const linkFolder = await realpath(dirname(current)).catch(() => dirname(current))
    // resolve() folds `dir/..`, a trailing `/` and a trailing `/.` lexically, as Windows does.
    const segments = target.split('/')
    if (
      process.platform === 'win32' ||
      !(segments.includes('..') || ['', '.'].includes(segments.at(-1) ?? ''))
    ) {
      current = resolve(linkFolder, target)
      continue
    }
    // POSIX follows `dir` before `..`; a missing folder keeps the raw spelling so callers see it is missing, not a lexical sibling.
    const raw = isAbsolute(target) ? target : `${linkFolder}/${target}`
    const folder = raw.endsWith('/') ? null : await realpath(dirname(raw)).catch(() => null)
    current = folder === null ? raw : join(folder, basename(raw))
  }
  return null
}

/** Lock real-parent/folded-name paths after following links; folding may over-serialize, and missing targets keep a stable key. */
async function editorWritePathKey(requestedPath: string): Promise<string | null> {
  const filePath = await followLocalFileSymlinks(requestedPath)
  if (filePath === null) {
    return null
  }
  let parentKey: string
  try {
    parentKey = await serializedParentDirectoryKey(filePath)
  } catch {
    // Lock ordering must not prevent saves on volumes lacking realpath support.
    parentKey = normalize(dirname(filePath))
  }
  return join(parentKey, basename(filePath).normalize('NFC').toLowerCase())
}

/** Null for missing/unknown inodes; stat follows symlinks. */
async function editorWriteInodeKey(filePath: string): Promise<string | null> {
  try {
    const stats = await stat(filePath, { bigint: true })
    // Ignore inode zero, shared by unrelated files on some 9P/SMB mounts.
    return stats.ino === 0n ? null : `${stats.dev}:${stats.ino}`
  } catch {
    return null
  }
}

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

/** Keeps links, owner and mode. False when the file is missing or needs a plain write. */
async function replaceTextInPlace(filePath: string, bytes: Buffer): Promise<boolean> {
  let handle: FileHandle
  try {
    handle = await open(filePath, constants.O_WRONLY)
  } catch {
    return false
  }
  let inPlace = false
  try {
    const { size } = await handle.stat()
    const overlap = Math.min(size, bytes.length)
    let added = overlap
    let replaced = 0
    let shortened = false
    try {
      // Anything a full disk can refuse goes before the old text is touched; APFS refuses to shorten.
      if (size > bytes.length) {
        await handle.truncate(bytes.length)
        shortened = true
      }
      while (added < bytes.length) {
        added += await writeSomeAt(handle, bytes, added, bytes.length)
      }
      while (replaced < overlap) {
        replaced += await writeSomeAt(handle, bytes, replaced, overlap)
      }
      // Until this, a power loss could keep the new bytes with the old length.
      await handle.sync()
      inPlace = true
      return true
    } catch (error) {
      // A copy-on-write disk can fill up midway; only a plain write can still save the text then.
      if (shortened || replaced > 0 || NO_IN_PLACE_WRITES.has(errnoCodeOrUnknown(error))) {
        return false
      }
      if (added > overlap) {
        await handle.truncate(size).catch(() => {})
      }
      throw error
    }
  } finally {
    const closed = handle.close()
    // A mount that refused the write can refuse the close too; the plain write must still run.
    await (inPlace ? closed : closed.catch(() => {}))
  }
}

async function writeTextFile(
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

/** Serialize compare/write by canonical path then inode across IPC/runtime writers; external-process races remain possible during the read.
 *  `beforeWrite` runs with `requestedPath` just before the write, after a guarded save's check and under its lock. */
export async function writeLocalTextFileWithDiskPrecondition(
  requestedPath: string,
  content: string,
  precondition: FileWriteDiskPrecondition | undefined,
  beforeWrite?: (path: string) => Promise<void>
): Promise<FileWriteResult> {
  // A UNC drive-mount file opens only through its drive path; locks key on that one spelling.
  const filePath = windowsFsPath(requestedPath)
  // Unguarded writes bypass locks held by stalled guarded saves.
  if (!precondition) {
    await assertLocalWriteTargetIsRegularFile(filePath)
    await beforeWrite?.(requestedPath)
    await writeTextFile(filePath, content)
    return FILE_WRITE_OK
  }
  const compareAndWrite = async (): Promise<FileWriteResult> => {
    const diskConflict = await checkLocalDiskWritePrecondition(filePath, precondition, content)
    if (diskConflict === 'identical') {
      return FILE_WRITE_UNCHANGED
    }
    if (diskConflict) {
      return { ok: false, diskConflict }
    }
    await assertLocalWriteTargetIsRegularFile(filePath)
    await beforeWrite?.(requestedPath)
    if (precondition.allowMissing === true) {
      // The file's folder may have been deleted with it.
      await ensureDirectory(dirname(filePath))
    }
    const { createMode } = precondition
    // The IPC path has no schema, so anything but plain permission bits takes the default mode.
    const isPermissionBits =
      typeof createMode === 'number' &&
      Number.isInteger(createMode) &&
      createMode >= 0 &&
      createMode <= 0o777
    await writeTextFile(filePath, content, isPermissionBits ? createMode : undefined)
    return FILE_WRITE_OK
  }
  // Refuse symlink loops whose baseline and shared lock cannot be proven.
  return runSerializedLocalFileWrite(filePath, compareAndWrite, () => ({
    ok: false,
    diskConflict: 'changed'
  }))
}

/** Runs one compare-and-write under the path and inode locks every editor save of the file shares. */
export function runLocalEditorWrite(
  filePath: string,
  compareAndWrite: () => Promise<FileWriteResult>
): Promise<FileWriteResult> {
  return runSerializedLocalFileWrite(filePath, compareAndWrite, () => ({
    ok: false,
    diskConflict: 'changed'
  }))
}

/** Every in-process writer that checks a file before replacing it shares this lock, so no two pass the check together. */
export async function runSerializedLocalFileWrite<T>(
  filePath: string,
  write: () => Promise<T>,
  unprovableLock: () => T
): Promise<T> {
  const lockPath = windowsFsPath(filePath)
  const pathKey = await editorWritePathKey(lockPath)
  if (pathKey === null) {
    return unprovableLock()
  }
  return runKeyedSerializedOperation(editorWritesByPath, pathKey, async () => {
    const inodeKey = await editorWriteInodeKey(lockPath)
    return inodeKey === null
      ? write()
      : runKeyedSerializedOperation(editorWritesByInode, inodeKey, write)
  })
}
