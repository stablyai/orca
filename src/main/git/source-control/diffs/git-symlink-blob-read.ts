import { readlink } from 'node:fs/promises'
import type { GitBlobReadResult } from './git-blob-read'
import { workingTreeReadFailure } from './working-tree-read-failure'

/** Git tracks a symlink as its target path text rather than the dereferenced file body. */
export async function readWorkingTreeSymlink(filePath: string): Promise<GitBlobReadResult> {
  try {
    const rawTarget = await readlink(filePath)
    // Windows returns backslash separators where Git stores '/'.
    const linkTarget = process.platform === 'win32' ? rawTarget.replaceAll('\\', '/') : rawTarget
    return { content: linkTarget, isBinary: false, exists: true, isSymlink: true }
  } catch (error) {
    return { ...workingTreeReadFailure(error), isSymlink: true }
  }
}
