import { basename, join, resolve } from 'node:path'
import { lstat } from '../../../filesystem/asar-transparent-fs'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { classifyImportSource } from './filesystem-import-source-stat'
import { deconflictCopyName } from '../../../../shared/file-import/import-copy-name'
import type { ImportItemResult } from '../../../../shared/file-import/filesystem-import-result'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  copyLocalFileNoFollow,
  preScanForSymlinks,
  recursiveCopyDir
} from './filesystem-import-local-tree-copy'

export async function importOneSource(
  sourcePath: string,
  destDir: string,
  reservedNames: Set<string>
): Promise<ImportItemResult> {
  const resolvedSource = resolve(sourcePath)

  const classified = await classifyImportSource(sourcePath, resolvedSource)
  if ('rejection' in classified) {
    return classified.rejection
  }
  const isDir = classified.stat.isDirectory()

  // Reject symlinks before creating destinations to avoid partially copied trees.
  if (isDir) {
    const hasSymlink = await preScanForSymlinks(resolvedSource)
    if (hasSymlink) {
      return { sourcePath, status: 'skipped', reason: 'symlink' }
    }
  }

  const originalName = basename(resolvedSource)
  const finalName = await deconflictCopyName(
    originalName,
    (n) => nameExists(destDir, n).then((exists) => exists || reservedNames.has(n)),
    { isDirectory: isDir }
  )
  const destPath = join(destDir, finalName)
  const renamed = finalName !== originalName

  try {
    await (isDir
      ? recursiveCopyDir(resolvedSource, destPath)
      : copyLocalFileNoFollow(resolvedSource, destPath))
  } catch (error) {
    return {
      sourcePath,
      status: 'failed',
      reason: errorMessage(error)
    }
  }

  return {
    sourcePath,
    status: 'imported',
    destPath,
    kind: isDir ? 'directory' : 'file',
    renamed
  }
}

async function nameExists(dir: string, name: string): Promise<boolean> {
  try {
    await lstat(join(dir, name))
    return true
  } catch (error) {
    if (isENOENT(error)) {
      return false
    }
    throw error
  }
}
