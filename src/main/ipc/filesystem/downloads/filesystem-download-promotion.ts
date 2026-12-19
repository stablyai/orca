import { randomUUID } from 'node:crypto'
import { link, lstat, open, rename, rm, stat, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  withTimeout,
  withTimeoutResult
} from '../../../../shared/concurrency/promise-timeout-fallback'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { serializedParentDirectoryKey } from '../../../filesystem/destination-serialized-local-rename'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'

export function decodeDownloadedFileContent(content: string, encoding: 'utf8' | 'base64'): Buffer {
  return encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8')
}

export function createSiblingTransferPath(destinationPath: string, suffix: string): string {
  // Keep staging beside destination so promotion rename stays on one volume.
  return join(dirname(destinationPath), `.${randomUUID()}.${suffix}`)
}

export async function cleanupLocalTransferPath(filePath: string | null): Promise<boolean> {
  if (!filePath) {
    return true
  }
  try {
    await rm(filePath, { force: true })
    return true
  } catch {
    return false
  }
}

export async function inspectDownloadDestination(
  destinationPath: string
): Promise<{ existed: boolean }> {
  try {
    const destinationStat = await stat(destinationPath)
    if (destinationStat.isDirectory()) {
      throw new Error('Cannot download to a directory')
    }
    return { existed: true }
  } catch (error) {
    if (isENOENT(error)) {
      return { existed: false }
    }
    throw error
  }
}

export async function assertDestinationStillUnclaimed(destinationPath: string): Promise<void> {
  try {
    await lstat(destinationPath)
  } catch (error) {
    if (isENOENT(error)) {
      return
    }
    throw error
  }
  throw destinationClaimed()
}

function destinationClaimed(): Error {
  return new Error('Destination file appeared before download completed')
}

const DOWNLOAD_MAINTENANCE_TIMEOUT_MS = 5_000
const REPLACE_DENIED = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST'])
const pendingManualSaves = new Set<string>()

async function manualSaveKey(tempPath: string, destinationPath: string): Promise<string> {
  // Use the generated sibling to check case sensitivity without creating another file.
  const stagedName = basename(tempPath)
  const uppercase = stagedName.toUpperCase()
  const alternate = uppercase === stagedName ? stagedName.toLowerCase() : uppercase
  const [parent, caseSensitive] = await Promise.all([
    serializedParentDirectoryKey(destinationPath).catch(() => dirname(destinationPath)),
    alternate !== stagedName &&
      lstat(join(dirname(tempPath), alternate)).then(() => false, isENOENT)
  ])
  const name = basename(destinationPath)
  const comparable = process.platform === 'darwin' ? name.normalize('NFC') : name
  return join(parent, caseSensitive ? comparable : comparable.toLowerCase())
}

export async function promoteDownloadedFile(
  tempPath: string,
  destinationPath: string,
  destinationExisted: boolean
): Promise<{ retainedLink: string } | undefined> {
  const key = await manualSaveKey(tempPath, destinationPath)
  if (pendingManualSaves.has(key)) {
    throw new Error('Another download is saving to this destination')
  }
  pendingManualSaves.add(key)
  let cleanup: ManualSaveCleanup
  try {
    cleanup = await finishManualSave(tempPath, destinationPath, destinationExisted)
  } finally {
    pendingManualSaves.delete(key)
  }

  // Commit is final. Stalled cleanup must not delay a successful save indefinitely.
  const [removed] = await Promise.all([
    removeStagedLink(cleanup.stagedLink),
    removeStagedLink(cleanup.backup)
  ])
  return !removed && cleanup.stagedLink ? { retainedLink: cleanup.stagedLink } : undefined
}

type ManualSaveCleanup = { stagedLink?: string; backup?: string }

function removeStagedLink(path?: string): Promise<boolean> {
  return path
    ? withTimeout(removeStagedLinkWithRetry(path), DOWNLOAD_MAINTENANCE_TIMEOUT_MS, false)
    : Promise.resolve(true)
}

async function removeStagedLinkWithRetry(tempPath: string): Promise<boolean> {
  if (await cleanupLocalTransferPath(tempPath)) {
    return true
  }
  try {
    await unlink(tempPath)
    return true
  } catch (error) {
    return isENOENT(error) || cleanupLocalTransferPath(tempPath)
  }
}

async function rejectDownloadDirectory(filePath: string): Promise<void> {
  if ((await lstat(filePath)).isDirectory()) {
    throw new Error('Cannot download to a directory')
  }
}

async function checkWhileBackedUp(check: Promise<void>): Promise<void> {
  if (!(await withTimeoutResult(check, DOWNLOAD_MAINTENANCE_TIMEOUT_MS)).ok) {
    throw new Error('Could not verify the download destination before replacement')
  }
}

async function claimDownloadPath(
  source: string,
  destinationPath: string,
  replacing: boolean
): Promise<ManualSaveCleanup> {
  try {
    await link(source, destinationPath)
    return { stagedLink: source }
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      throw destinationClaimed()
    }
  }
  // A sibling rename keeps the file whole on volumes that refuse hard links.
  const check = assertDestinationStillUnclaimed(destinationPath)
  await (replacing ? checkWhileBackedUp(check) : check)
  await rename(source, destinationPath)
  return {}
}

async function finishManualSave(
  tempPath: string,
  destinationPath: string,
  destinationExisted: boolean
): Promise<ManualSaveCleanup> {
  if (!destinationExisted) {
    return claimDownloadPath(tempPath, destinationPath, false)
  }
  await rejectDownloadDirectory(destinationPath)
  try {
    await rename(tempPath, destinationPath)
    return {}
  } catch (error) {
    // Windows can allow moving an open or read-only file but refuse to replace it directly.
    if (!REPLACE_DENIED.has(errnoCodeOrUnknown(error))) {
      throw error
    }
  }
  return replaceViaBackup(tempPath, destinationPath)
}

async function replaceViaBackup(
  tempPath: string,
  destinationPath: string
): Promise<ManualSaveCleanup> {
  const backup = createSiblingTransferPath(destinationPath, 'backup')
  await rename(destinationPath, backup)
  try {
    // A folder may have taken the selected file's place. Bound reads while its name is absent.
    await checkWhileBackedUp(rejectDownloadDirectory(backup))
    return { ...(await claimDownloadPath(tempPath, destinationPath, true)), backup }
  } catch (error) {
    try {
      const restored = await claimDownloadPath(backup, destinationPath, true)
      if (!(await removeStagedLink(restored.stagedLink))) {
        throw new Error('Could not remove the download backup')
      }
    } catch (restoreError) {
      throw new Error(
        `Could not fully restore ${destinationPath}. Check ${backup} for the previous version.`,
        { cause: restoreError }
      )
    }
    throw error
  }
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
    const reason = failure instanceof Error ? failure.message : String(failure)
    throw new Error(
      `Saving to ${targetPath} stopped partway (${reason}). An incomplete file may be left there.`,
      { cause: failure }
    )
  }
}

export type DownloadFileResult = { canceled: true } | { canceled: false; destinationPath: string }

export const DOWNLOAD_SESSION_TTL_MS = 30 * 60 * 1000
