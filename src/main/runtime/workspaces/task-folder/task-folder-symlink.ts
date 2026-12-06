import fs from 'node:fs/promises'
import path from 'node:path'

/** Removes a POSIX symlink or Windows file symlink/directory junction without touching its target. */
export async function removeSymlinkOrJunction(targetPath: string): Promise<void> {
  try {
    await fs.unlink(targetPath)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'EPERM' || code === 'EISDIR') {
      await fs.rmdir(targetPath)
      return
    }
    throw error
  }
}

/** Refuses to operate if `taskFolderRoot` was replaced by a symlink or non-directory. */
export async function assertRealTaskFolderRoot(taskFolderRoot: string): Promise<void> {
  const rootStat = await fs.lstat(taskFolderRoot).catch(() => null)
  if (rootStat && (rootStat.isSymbolicLink() || !rootStat.isDirectory())) {
    throw new Error(
      `Refusing to clean up TaskFolder root because it is not a real directory: ${taskFolderRoot}`
    )
  }
}

/** Safely removes `<taskFolderRoot>/.orca` (only if a real directory, never following symlinks), manifest, and empty root. */
export async function finalizeTaskFolderRootRemoval(
  taskFolderRoot: string,
  manifestPath: string
): Promise<void> {
  const orcaDir = path.join(taskFolderRoot, '.orca')
  const orcaDirStat = await fs.lstat(orcaDir).catch(() => null)
  if (orcaDirStat && !orcaDirStat.isSymbolicLink() && orcaDirStat.isDirectory()) {
    await fs.rm(orcaDir, { recursive: true, force: true }).catch(() => undefined)
  }
  await fs.rm(manifestPath, { force: true }).catch(() => undefined)
  await fs.rmdir(taskFolderRoot).catch(() => undefined)
}
