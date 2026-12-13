import { basename, join, resolve } from 'node:path'
import { lstat } from '../../../filesystem/asar-transparent-fs'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { classifyImportSource } from './filesystem-import-source-stat'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { deconflictCopyName } from '../../../../shared/file-import/import-copy-name'
import type { ImportItemResult } from '../../../../shared/file-import/filesystem-import-result'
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
  // Windows answers EPERM over UNC into a WSL drive mount; fs calls use the drive path instead.
  const resolvedSource = windowsFsPath(resolve(sourcePath))
  const fsDestDir = windowsFsPath(destDir)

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
  const finalName = await deconflictCopyName(originalName, (n) =>
    nameExists(fsDestDir, n).then((exists) => exists || reservedNames.has(n))
  )
  // Report the destination in the caller's spelling; only fs calls see the drive path.
  const destPath = join(destDir, finalName)
  const fsDestPath = join(fsDestDir, finalName)
  const renamed = finalName !== originalName

  try {
    await (isDir
      ? recursiveCopyDir(resolvedSource, fsDestPath)
      : copyLocalFileNoFollow(resolvedSource, fsDestPath))
  } catch (error) {
    return {
      sourcePath,
      status: 'failed',
      reason: error instanceof Error ? error.message : String(error)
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
