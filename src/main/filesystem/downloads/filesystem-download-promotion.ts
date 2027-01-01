import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { link, lstat, open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileWriteRefusedError } from '#shared/file-write/file-write-disk-precondition'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { errorMessage } from '#shared/errors/error-message'
import { changeMacosFileFlags } from '../macos-file-flags'
import { isENOENT } from '../local-file-io/filesystem-path-containment'
import { linkWithoutReplacing } from '../link-without-replacing'

export function decodeDownloadedFileContent(content: string, encoding: 'utf8' | 'base64'): Buffer {
  return encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8')
}

export function createSiblingTransferPath(destinationPath: string, suffix: string): string {
  // Keep staging beside destination so promotion rename stays on one volume.
  return join(dirname(destinationPath), `.${randomUUID()}.${suffix}`)
}

/** iCloud Drive marks the staged dot-file hidden, and the file keeps that flag under its saved name. */
async function showSavedFileInFinder(filePath: string): Promise<void> {
  if (process.platform === 'darwin') {
    await changeMacosFileFlags(filePath, 'nohidden')
  }
}

export async function cleanupLocalTransferPath(filePath: string | null): Promise<void> {
  if (!filePath) {
    return
  }
  await rm(filePath, { force: true }).catch(() => {})
}

export type DownloadDestinationVersion = { fileIds: string; content: string }

// No ctime: tags, chmod and sync tools change it without touching the content.
function destinationVersionOf(entry: BigIntStats, file: BigIntStats): DownloadDestinationVersion {
  return {
    fileIds: [entry.dev, entry.ino, file.dev, file.ino].join(':'),
    content: [entry.size, entry.mtimeNs, file.size, file.mtimeNs].join(':')
  }
}

/** What is at the destination now, for a symlink both the link and its target; null when the name is free. */
export async function inspectDownloadDestination(
  destinationPath: string
): Promise<DownloadDestinationVersion | null> {
  let entry: BigIntStats
  try {
    entry = await lstat(destinationPath, { bigint: true })
  } catch (error) {
    if (isENOENT(error)) {
      return null
    }
    throw error
  }
  let file: BigIntStats
  if (entry.isSymbolicLink()) {
    try {
      file = await stat(destinationPath, { bigint: true })
    } catch (error) {
      if (isENOENT(error)) {
        throw new Error('Cannot download to a dangling symlink')
      }
      throw error
    }
  } else {
    file = entry
  }
  if (file.isDirectory()) {
    throw new Error('Cannot download to a directory')
  }
  return destinationVersionOf(entry, file)
}

export async function assertDestinationStillUnclaimed(destinationPath: string): Promise<void> {
  try {
    // lstat catches dangling symlinks that stat reports as ENOENT.
    await lstat(destinationPath)
  } catch (error) {
    if (isENOENT(error)) {
      return
    }
    throw error
  }
  throw new Error('Destination file appeared before download completed')
}

async function copyWithoutReplacing(
  from: string,
  to: string,
  onExists: () => Error
): Promise<void> {
  try {
    // O_CREAT|O_EXCL copy avoids the check-then-rename overwrite race on volumes without hard links.
    await copyIntoNewFile(from, to)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      throw onExists()
    }
    throw error
  }
  await cleanupLocalTransferPath(from)
}

/** Refuses when another save (or dangling symlink) took the name; falls back to exclusive copy without hard links. */
async function moveWithoutReplacing(from: string, to: string): Promise<void> {
  let linked: boolean
  try {
    linked = await linkWithoutReplacing(from, to)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (!NO_HARD_LINK_CODES.has(code) || (await lstat(from)).isSymbolicLink()) {
      throw error
    }
    await copyWithoutReplacing(from, to, () => new FileWriteRefusedError())
    return
  }
  if (!linked) {
    throw new FileWriteRefusedError()
  }
  await cleanupLocalTransferPath(from)
}

export async function promoteDownloadedFile(
  tempPath: string,
  destinationPath: string,
  destinationVersion: DownloadDestinationVersion | null
): Promise<void> {
  if (destinationVersion === null) {
    try {
      // Unlike rename, link fails when another save (or dangling symlink) took the name first.
      await link(tempPath, destinationPath)
      await cleanupLocalTransferPath(tempPath)
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      const existsError = () =>
        new Error('Destination file appeared before download completed', { cause: error })
      if (code === 'EEXIST') {
        throw existsError()
      }
      if (!NO_HARD_LINK_CODES.has(code)) {
        throw error
      }
      await copyWithoutReplacing(tempPath, destinationPath, existsError)
    }
    await showSavedFileInFinder(destinationPath)
    return
  }

  const current = await inspectDownloadDestination(destinationPath)
  if (
    current?.fileIds !== destinationVersion.fileIds ||
    current.content !== destinationVersion.content
  ) {
    throw new FileWriteRefusedError()
  }
  const backupPath = createSiblingTransferPath(destinationPath, 'backup')
  await rename(destinationPath, backupPath)
  try {
    // An editor can save between the check and the move. FAT volumes can change a file's ID on rename.
    const moved = await inspectDownloadDestination(backupPath)
    if (moved?.content !== destinationVersion.content) {
      throw new FileWriteRefusedError()
    }
    await moveWithoutReplacing(tempPath, destinationPath)
  } catch (error) {
    try {
      await moveWithoutReplacing(backupPath, destinationPath)
    } catch (restoreError) {
      console.warn(`[downloads] Kept the previous file at ${backupPath}:`, restoreError)
    }
    throw error
  }
  await showSavedFileInFinder(destinationPath)
  // A writer with an open handle can still update the old file while we claim the name.
  const latest = await inspectDownloadDestination(backupPath).catch(() => null)
  if (latest?.content !== destinationVersion.content) {
    console.warn(`[downloads] Skipped cleanup of a changed or unreadable backup at ${backupPath}`)
    return
  }
  await cleanupLocalTransferPath(backupPath)
}

const COPY_FALLBACK_CHUNK_BYTES = 1024 * 1024
// Volumes without hard links (FAT, exFAT, some network shares).
const NO_HARD_LINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'])

/**
 * Moves the finished file to the first name nothing holds, never replacing a file: a link (or, on
 * a volume without links, an exclusive create that the file is then copied into) fails when the
 * name was taken while it downloaded, and the next free name is tried. `signal` is checked only
 * before a name is claimed; once a copy into a new file starts, it runs to the end.
 */
export async function promoteDownloadedFileWithoutOverwrite(
  tempPath: string,
  destinationPath: string,
  nextFreePath: () => Promise<string>,
  signal?: AbortSignal
): Promise<string> {
  let target = destinationPath
  let hardLinks = true
  for (let attempt = 0; attempt < 8; attempt += 1) {
    signal?.throwIfAborted()
    try {
      await (hardLinks ? link(tempPath, target) : copyIntoNewFile(tempPath, target))
      await cleanupLocalTransferPath(tempPath)
      await showSavedFileInFinder(target)
      return target
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      if (code === 'EEXIST') {
        target = await nextFreePath()
      } else if (hardLinks && NO_HARD_LINK_CODES.has(code)) {
        hardLinks = false
      } else {
        throw error
      }
    }
  }
  throw new Error('Could not choose a unique file name in Downloads.')
}

/**
 * Writes through the handle that created the file, so nothing another app saves there is touched.
 * Once created, the file is never removed or renamed here, even when the copy fails: Node can't
 * remove a file by its handle, and removing it by name could take a file another app saved under
 * that name in between. A failed copy says where it stopped and that an incomplete file may be
 * left there; it can't say more, since another app may have replaced or removed that name since.
 *
 * Errors: the first failure reading the staged copy or writing the new file is the one reported;
 * the new file is always closed, and its close failing (a lost write) is reported when nothing
 * failed before. Closing the read-only staged copy is best effort: nothing it wrote can be lost.
 */
async function copyIntoNewFile(sourcePath: string, targetPath: string): Promise<void> {
  const target = await open(targetPath, 'wx')
  let failed = false
  let failure: unknown = null
  let source: FileHandle | null = null
  try {
    source = await open(sourcePath, 'r')
    const buffer = Buffer.alloc(COPY_FALLBACK_CHUNK_BYTES)
    for (;;) {
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) {
        break
      }
      for (let written = 0; written < bytesRead;) {
        written += (await target.write(buffer, written, bytesRead - written)).bytesWritten
      }
    }
  } catch (error) {
    failed = true
    failure = error
  }
  await source?.close().catch(() => {})
  // Network shares and full disks can report a lost write only when the file closes.
  await target.close().catch((error: unknown) => {
    if (!failed) {
      failed = true
      failure = error
    }
  })
  if (failed) {
    const reason = errorMessage(failure)
    throw new Error(
      `Saving to ${targetPath} stopped partway (${reason}). An incomplete file may be left there.`,
      { cause: failure }
    )
  }
}

export type DownloadFileResult = { canceled: true } | { canceled: false; destinationPath: string }

export const DOWNLOAD_SESSION_TTL_MS = 30 * 60 * 1000
