import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, realpath, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FileBytesWritePrecondition } from '../../../shared/file-write/file-bytes-write'
import {
  FILE_WRITE_OK,
  type FileWriteResult
} from '../../../shared/file-write/file-write-disk-precondition'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isENOENT } from './filesystem-path-containment'
import { followLocalFileSymlinks, runLocalEditorWrite } from './local-disk-write-precondition'
import { assertLocalWriteTargetIsRegularFile } from './local-regular-file-read'

async function sha256OfFile(filePath: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk)
    }
  } catch (error) {
    if (isENOENT(error)) {
      return null
    }
    throw error
  }
  return hash.digest('hex')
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

/**
 * Replaces a file's bytes atomically (sibling temp file, then rename) unless it no longer holds
 * the bytes the editor loaded. A symlink is followed, so its target is replaced, not the link.
 */
export async function replaceLocalFileBytesIfUnchanged(
  requestedPath: string,
  writeTemp: (tempPath: string, createOptions: { mode?: number }) => Promise<void>,
  precondition: FileBytesWritePrecondition
): Promise<FileWriteResult> {
  const filePath = windowsFsPath(requestedPath)
  return runLocalEditorWrite(filePath, async () => {
    const target = await realpath(filePath).catch((error: unknown) => {
      if (isENOENT(error)) {
        return missingFileWriteTarget(filePath)
      }
      throw error
    })
    if (target === null) {
      return { ok: false, diskConflict: 'changed' }
    }
    if (precondition.expectedSha256 !== undefined) {
      const current = await sha256OfFile(target)
      if (current === null && precondition.allowMissing !== true) {
        return { ok: false, diskConflict: 'missing' }
      }
      if (current !== null && current !== precondition.expectedSha256) {
        return { ok: false, diskConflict: 'changed' }
      }
    }
    await assertLocalWriteTargetIsRegularFile(target)
    const mode = await stat(target).then(
      (stats) => stats.mode & 0o7777,
      () => null
    )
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
      await renameFileWithWindowsRetryAsync(temp, target)
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
    return FILE_WRITE_OK
  })
}
