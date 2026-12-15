// A linked worktree's own `.git` file names its record; Repair checks it before naming the folder.
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * A worktree folder as Repair finds it. `missing` only when nothing is there (ENOENT, ENOTDIR);
 * any other error (EACCES, EPERM, EIO…) is `unreadable`, since the folder may still exist.
 * `link` is the `gitdir:` in its `.git` file; null when that is missing, a folder, or names none.
 */
export type WorktreeFolderCheck =
  | { state: 'missing' | 'unreadable' }
  | { state: 'present'; link: string | null }

const errorCode = (error: unknown): unknown =>
  error instanceof Error && 'code' in error ? error.code : undefined

const isGone = (error: unknown): boolean =>
  errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR'

export async function checkWorktreeFolder(worktreeDir: string): Promise<WorktreeFolderCheck> {
  try {
    await stat(worktreeDir)
  } catch (error) {
    return { state: isGone(error) ? 'missing' : 'unreadable' }
  }
  let text: string
  try {
    text = await readFile(join(worktreeDir, '.git'), 'utf8')
  } catch (error) {
    // No `.git` file, or a `.git` folder: the folder holds no linked worktree.
    if (isGone(error) || errorCode(error) === 'EISDIR') {
      return { state: 'present', link: null }
    }
    return { state: 'unreadable' }
  }
  return { state: 'present', link: /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() || null }
}
