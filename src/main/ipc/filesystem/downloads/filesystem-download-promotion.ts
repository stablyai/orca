import { randomUUID } from 'node:crypto'
import { link, lstat, open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileWriteRefusedError } from '#shared/file-write/file-write-disk-precondition'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { errorMessage } from '../../../../shared/errors/error-message'
import { changeMacosFileFlags } from '../../../filesystem/macos-file-flags'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'
import { linkWithoutReplacing } from '../../../filesystem/link-without-replacing'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { translateMain } from '../../../i18n/main-i18n'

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

export type DownloadDestinationVersion = { identity: string; ctimeNs: bigint }

export async function inspectDownloadDestination(
  destinationPath: string
): Promise<DownloadDestinationVersion | null> {
  try {
    const entry = await lstat(destinationPath, { bigint: true })
    const file = entry.isSymbolicLink() ? await stat(destinationPath, { bigint: true }) : entry
    if (file.isDirectory()) {
      throw new Error('Cannot download to a directory')
    }
    // Moving the entry to backup can change its ctime, but not the symlink target's.
    const target = entry === file ? '' : fileStatSignature(file)
    return {
      identity: [entry.dev, entry.ino, entry.mode, entry.size, entry.mtimeNs, target].join(':'),
      ctimeNs: entry.ctimeNs
    }
  } catch (error) {
    if (isENOENT(error)) {
      return null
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
  throw new Error('Destination file appeared before download completed')
}

function destinationChanged(): never {
  throw new FileWriteRefusedError(
    translateMain(
      'native.download.destinationChanged',
      'The destination changed during the download. Try again.'
    )
  )
}

async function matchesDownloadDestination(
  path: string,
  expected: DownloadDestinationVersion
): Promise<boolean> {
  const current = await inspectDownloadDestination(path)
  return current?.identity === expected.identity && current.ctimeNs === expected.ctimeNs
}

export async function promoteDownloadedFile(
  tempPath: string,
  destinationPath: string,
  destinationVersion: DownloadDestinationVersion | null
): Promise<void> {
  if (destinationVersion === null) {
    try {
      // Unlike rename, link fails when another save took the name first.
      await link(tempPath, destinationPath)
      await cleanupLocalTransferPath(tempPath)
    } catch {
      // The name is taken, or the volume has no hard links.
      await assertDestinationStillUnclaimed(destinationPath)
      await rename(tempPath, destinationPath)
    }
    await showSavedFileInFinder(destinationPath)
    return
  }

  if (!(await matchesDownloadDestination(destinationPath, destinationVersion))) {
    destinationChanged()
  }
  const backupPath = createSiblingTransferPath(destinationPath, 'backup')
  await rename(destinationPath, backupPath)
  let moved: DownloadDestinationVersion | null
  try {
    // An editor can replace the file between the check and the move.
    moved = await inspectDownloadDestination(backupPath)
    if (moved?.identity !== destinationVersion.identity) {
      destinationChanged()
    }
    await promoteDownloadedFileWithoutOverwrite(tempPath, destinationPath, destinationChanged)
  } catch (error) {
    if (!(await linkWithoutReplacing(backupPath, destinationPath).catch(() => false))) {
      throw new Error(
        translateMain(
          'native.download.backupRetained',
          'Could not restore the previous file. Check the backup at {{path}}. {{reason}}',
          { path: backupPath, reason: errorMessage(error) }
        ),
        { cause: error }
      )
    }
    await cleanupLocalTransferPath(backupPath)
    throw error
  }
  // An open handle can still write to the moved file while the download is being copied.
  if (!(await matchesDownloadDestination(backupPath, moved).catch(() => false))) {
    throw new Error(
      translateMain(
        'native.download.backupChanged',
        'Download saved. The previous file may have changed. Check the backup at {{path}}.',
        { path: backupPath }
      )
    )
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
