import { createHash, randomUUID } from 'node:crypto'
import { chmod, realpath, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FileBytesWritePrecondition } from '#shared/file-write/file-bytes-write'
import {
  FILE_WRITE_OK,
  isConfirmedFileNotFoundError,
  type FileWriteResult
} from '#shared/file-write/file-write-disk-precondition'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { lstatBigInt } from '../asar-transparent-fs'
import { fileStatSignature } from '../file-stat-signature'
import {
  followLocalFileSymlinks,
  pathSignature,
  runLocalEditorWrite
} from './local-disk-write-precondition'
import {
  assertLocalWriteTargetIsRegularFile,
  openLocalRegularFile
} from './local-regular-file-read'

async function byteWriteConflict(
  filePath: string,
  { expectedSha256, allowMissing }: FileBytesWritePrecondition,
  signatureAtPath = async (_path: string, opened: string): Promise<string> => opened
): Promise<'changed' | 'missing' | null> {
  if (expectedSha256 === undefined) {
    return null
  }
  try {
    const { handle } = await openLocalRegularFile(filePath)
    const hash = createHash('sha256')
    let signature: string
    try {
      const opened = fileStatSignature(await handle.stat({ bigint: true }))
      signature = await signatureAtPath(filePath, opened)
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        hash.update(chunk)
      }
    } finally {
      await handle.close()
    }
    // A rename during the read leaves the open handle pointing at the old bytes.
    const current = fileStatSignature(await lstatBigInt(filePath))
    return current === signature && hash.digest('hex') === expectedSha256 ? null : 'changed'
  } catch (error) {
    if (isConfirmedFileNotFoundError(error)) {
      return allowMissing === true ? null : 'missing'
    }
    throw error
  }
}

export async function localFileHasSavedBytes(
  path: string,
  expectedSha256: string
): Promise<boolean> {
  const target = await realpath(windowsFsPath(path))
  return (await byteWriteConflict(target, { expectedSha256 }, pathSignature)) === null
}

/** A dangling link's target when its folder exists; otherwise the requested path. */
async function missingFileWriteTarget(filePath: string): Promise<string | null> {
  const target = await followLocalFileSymlinks(filePath)
  if (target === null) {
    return null
  }
  const targetFolderExists =
    !target.endsWith('/') &&
    (await stat(dirname(target)).then(
      (stats) => stats.isDirectory(),
      () => false
    ))
  return targetFolderExists ? target : filePath
}

async function resolveLocalBytesWriteTarget(filePath: string): Promise<string | null> {
  return realpath(filePath).catch((error: unknown) => {
    if (isConfirmedFileNotFoundError(error)) {
      return missingFileWriteTarget(filePath)
    }
    throw error
  })
}

/**
 * Replaces a file's bytes atomically (sibling temp file, then rename) unless it no longer holds
 * the bytes the editor loaded. A symlink is followed, so its target is replaced, not the link.
 */
export async function replaceLocalFileBytesIfUnchanged(
  requestedPath: string,
  writeTemp: (tempPath: string, createOptions: { mode?: number }) => Promise<void>,
  precondition: FileBytesWritePrecondition,
  beforeRename?: () => void
): Promise<FileWriteResult> {
  const filePath = windowsFsPath(requestedPath)
  return runLocalEditorWrite(filePath, async () => {
    const target = await resolveLocalBytesWriteTarget(filePath)
    if (target === null) {
      return { ok: false, diskConflict: 'changed' }
    }
    await assertLocalWriteTargetIsRegularFile(target)
    const mode = await stat(target).then(
      (stats) => stats.mode & 0o7777,
      (error: unknown) => {
        if (isConfirmedFileNotFoundError(error)) {
          return null
        }
        throw error
      }
    )
    if (
      mode === null &&
      precondition.expectedSha256 !== undefined &&
      precondition.allowMissing !== true
    ) {
      return { ok: false, diskConflict: 'missing' }
    }
    // Not derived from the basename: a valid long name plus a suffix can exceed NAME_MAX.
    const temp = join(dirname(target), `.orca-save-${randomUUID()}`)
    try {
      // Keep replacements private until the complete file can take the target's permissions.
      await writeTemp(
        temp,
        mode === null || process.platform === 'win32' ? {} : { mode: mode & 0o600 }
      )
      if (mode !== null) {
        await chmod(temp, mode)
      }
      let diskConflict: 'changed' | 'missing' | null = null
      await renameFileWithWindowsRetryAsync(temp, target, async () => {
        // Re-resolve before rename so a redirected link cannot overwrite its old target.
        const currentTarget = await resolveLocalBytesWriteTarget(filePath)
        if (currentTarget !== target) {
          diskConflict = 'changed'
          return false
        }
        diskConflict = await byteWriteConflict(target, precondition)
        if (diskConflict !== null) {
          return false
        }
        beforeRename?.()
        return true
      })
      if (diskConflict) {
        return { ok: false, diskConflict }
      }
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
    return FILE_WRITE_OK
  })
}
