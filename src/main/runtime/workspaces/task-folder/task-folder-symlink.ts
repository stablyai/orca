import fs from 'node:fs/promises'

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
