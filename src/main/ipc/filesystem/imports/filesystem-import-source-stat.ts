import type { Stats } from 'node:fs'
import { lstat } from '../../../filesystem/asar-transparent-fs'
import type { ImportSkipReason } from '../../../../shared/file-import/filesystem-import-result'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'

export type ImportSourceRejection =
  | { sourcePath: string; status: 'skipped'; reason: ImportSkipReason }
  | { sourcePath: string; status: 'failed'; reason: string }

export async function classifyImportSource(
  sourcePath: string,
  resolvedSource: string
): Promise<{ stat: Stats } | { rejection: ImportSourceRejection }> {
  // lstat before canonicalization so top-level symlinks are rejected, not followed.
  let stat: Stats
  try {
    stat = await lstat(resolvedSource)
  } catch (error) {
    if (isENOENT(error)) {
      return { rejection: { sourcePath, status: 'skipped', reason: 'missing' } }
    }
    if (isPermissionError(error)) {
      return { rejection: { sourcePath, status: 'skipped', reason: 'permission-denied' } }
    }
    return { rejection: { sourcePath, status: 'failed', reason: errorMessage(error) } }
  }
  // Symlinks can escape the dropped subtree and differ across platforms.
  if (stat.isSymbolicLink()) {
    return { rejection: { sourcePath, status: 'skipped', reason: 'symlink' } }
  }
  if (!stat.isFile() && !stat.isDirectory()) {
    return { rejection: { sourcePath, status: 'skipped', reason: 'unsupported' } }
  }
  return { stat }
}
