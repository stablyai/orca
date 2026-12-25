import { isUtf8 } from 'node:buffer'
import {
  diskBaselineSignatureLength,
  utf8ByteSizeCanDecodeToLength
} from '../../../shared/file-write/disk-baseline-signature'
import { hasUtf16ByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  compareDiskWritePrecondition,
  FILE_WRITE_OK,
  FILE_WRITE_UNCHANGED,
  type FileWriteDiskComparison,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../shared/file-write/file-write-disk-precondition'
import { open, readlink, realpath, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { serializedParentDirectoryKey } from '../destination-serialized-local-rename'
import { ensureDirectory } from '../ensure-directory'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  assertLocalWriteTargetIsRegularFile,
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded,
  readLocalFilePrefix
} from './local-regular-file-read'
import { isBinaryBuffer } from '../../../shared/file-preview/binary-buffer'
import { diskSignatureOfUtf8 } from './utf8-disk-signature'
import { diskSignatureOfUtf16Text } from './utf16-disk-signature'

/** Larger than any text the editor opens; a UTF-16 compare beyond it refuses without reading. */
const MAX_UTF16_SAVE_COMPARE_BYTES = 64 * 1024 * 1024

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
    // A UTF-16 copy never round-trips a UTF-8 save, and its byte length says nothing about the
    // decoded length the tab baselined. The app stamps two kinds of baseline: an editor tab signs
    // the decoded text, a diff tab signs the raw bytes as UTF-8. Compare after a bounded read.
    const utf16 = hasUtf16ByteOrderMark(await readLocalFilePrefix(handle, 4))
    if (utf16 && stats.size > MAX_UTF16_SAVE_COMPARE_BYTES) {
      return 'changed'
    }
    // Impossible decoded lengths reject before reading large files.
    const baselineFits =
      utf16 ||
      (expectedLength !== null && utf8ByteSizeCanDecodeToLength(stats.size, expectedLength))
    if (!baselineFits && stats.size !== written.length) {
      return 'changed'
    }
    let buffer: Buffer
    try {
      buffer = await readLocalFileBounded(
        handle,
        utf16
          ? stats.size
          : Math.max(expectedLength !== null ? expectedLength * 3 : 0, written.length),
        stats.size
      )
    } catch (error) {
      // Growth past the bounded read proves neither baseline nor save can match.
      if (error instanceof FileTooLargeError) {
        return 'changed'
      }
      throw error
    }
    if (utf16) {
      // Compare only the representation the baseline was taken over: a decoded text baseline and a
      // raw-byte diff baseline may spell the same hash for different disk bytes.
      // Older callers omit the kind and sign the raw bytes as UTF-8.
      const matches =
        precondition.expectedSignatureKind === 'decoded-text'
          ? (await diskSignatureOfUtf16Text(buffer)) === precondition.expectedSignature
          : (await diskSignatureOfUtf8(buffer)) === precondition.expectedSignature
      if (!matches) {
        return 'changed'
      }
      return precondition.requireLosslessUtf8 ? 'not-utf8' : null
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

/** Creates the file with `mode` past the umask; false when the path exists. */
async function createTextFileWithMode(
  filePath: string,
  content: string,
  mode: number
): Promise<boolean> {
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
  try {
    await handle.writeFile(content, 'utf-8')
    // A filesystem without modes still keeps the restored text.
    await handle.chmod(mode).catch(() => {})
  } finally {
    await handle.close()
  }
  return true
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
    await writeFile(filePath, content, 'utf-8')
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
    const created =
      typeof createMode === 'number' &&
      Number.isInteger(createMode) &&
      createMode >= 0 &&
      createMode <= 0o777 &&
      (await createTextFileWithMode(filePath, content, createMode))
    if (!created) {
      await writeFile(filePath, content, 'utf-8')
    }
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
