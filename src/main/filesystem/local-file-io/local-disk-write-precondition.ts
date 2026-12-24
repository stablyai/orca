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
  type FileWriteSuccess,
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
  localFileIdentity,
  openLocalWriteTarget,
  openLocalRegularFile,
  readLocalFileBounded
} from './local-regular-file-read'
import { isBinaryBuffer } from '../../../shared/file-preview/binary-buffer'
import { diskSignatureOfUtf8 } from './utf8-disk-signature'

async function identifyWrittenFile(
  handle: FileHandle,
  result: FileWriteSuccess
): Promise<FileWriteSuccess> {
  const info = await handle.stat({ bigint: true }).catch(() => null)
  return { ...result, fileIdentity: info ? (localFileIdentity(info) ?? null) : null }
}

async function writeTextFile(
  filePath: string,
  content: string,
  includeFileIdentity: boolean
): Promise<FileWriteSuccess> {
  if (!includeFileIdentity) {
    await writeFile(filePath, content, 'utf8')
    return FILE_WRITE_OK
  }
  const handle = await open(filePath, 'w')
  try {
    await handle.writeFile(content, 'utf8')
    return await identifyWrittenFile(handle, FILE_WRITE_OK)
  } finally {
    await handle.close()
  }
}

/** Reads the file the writer is about to replace and reports why it no longer matches the baseline. */
export async function checkLocalDiskWritePrecondition(
  filePath: string,
  precondition: FileWriteDiskPrecondition,
  content: string,
  includeFileIdentity = false
): Promise<FileWriteDiskComparison | FileWriteSuccess> {
  let opened: Awaited<ReturnType<typeof openLocalRegularFile>>
  try {
    opened = await openLocalRegularFile(filePath)
  } catch (error) {
    // Error messages contain user paths that can spell arbitrary error codes.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return precondition.expectedFileIdentity !== undefined
        ? 'missing'
        : compareDiskWritePrecondition(precondition, null, content)
    }
    throw error
  }
  const { handle, stats } = opened
  try {
    if (
      precondition.expectedFileIdentity !== undefined &&
      localFileIdentity(await handle.stat({ bigint: true })) !== precondition.expectedFileIdentity
    ) {
      return 'changed'
    }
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
      return includeFileIdentity
        ? await identifyWrittenFile(handle, FILE_WRITE_UNCHANGED)
        : 'identical'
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
    return localFileIdentity(stats) ?? null
  } catch {
    return null
  }
}

/** Creates the file with the requested mode past the umask. An existing path needs a normal write. */
async function createTextFileWithMode(
  filePath: string,
  content: string,
  mode: number,
  includeFileIdentity: boolean
): Promise<FileWriteSuccess | false> {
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
    return includeFileIdentity ? await identifyWrittenFile(handle, FILE_WRITE_OK) : FILE_WRITE_OK
  } finally {
    await handle.close()
  }
}

/** Serialize compare/write by canonical path then inode across IPC/runtime writers; external-process races remain possible during the read.
 *  `beforeWrite` runs with `requestedPath` just before the write, after a guarded save's check and under its lock. */
export async function writeLocalTextFileWithDiskPrecondition(
  requestedPath: string,
  content: string,
  precondition: FileWriteDiskPrecondition | undefined,
  beforeWrite?: (path: string) => Promise<void>,
  includeFileIdentity = false
): Promise<FileWriteResult> {
  // A UNC drive-mount file opens only through its drive path; locks key on that one spelling.
  const filePath = windowsFsPath(requestedPath)
  // Unguarded writes bypass locks held by stalled guarded saves.
  if (!precondition) {
    await assertLocalWriteTargetIsRegularFile(filePath)
    await beforeWrite?.(requestedPath)
    return writeTextFile(filePath, content, includeFileIdentity)
  }
  const compareAndWrite = async (): Promise<FileWriteResult> => {
    const diskConflict = await checkLocalDiskWritePrecondition(
      filePath,
      precondition,
      content,
      includeFileIdentity
    )
    if (diskConflict && typeof diskConflict === 'object') {
      return diskConflict
    }
    if (diskConflict === 'identical') {
      return FILE_WRITE_UNCHANGED
    }
    if (diskConflict) {
      return { ok: false, diskConflict }
    }
    await assertLocalWriteTargetIsRegularFile(filePath)
    await beforeWrite?.(requestedPath)
    if (precondition.expectedFileIdentity !== undefined) {
      // A redirected symlink must never choose the file to truncate after the comparison.
      const handle = await openLocalWriteTarget(filePath)
      if (!handle) {
        return { ok: false, diskConflict: 'missing' }
      }
      try {
        if (
          localFileIdentity(await handle.stat({ bigint: true })) !==
          precondition.expectedFileIdentity
        ) {
          return { ok: false, diskConflict: 'changed' }
        }
        await handle.truncate(0)
        await handle.writeFile(content, 'utf8')
        return includeFileIdentity
          ? { ok: true, fileIdentity: precondition.expectedFileIdentity }
          : FILE_WRITE_OK
      } finally {
        await handle.close()
      }
    }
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
      (await createTextFileWithMode(filePath, content, createMode, includeFileIdentity))
    return created || writeTextFile(filePath, content, includeFileIdentity)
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
