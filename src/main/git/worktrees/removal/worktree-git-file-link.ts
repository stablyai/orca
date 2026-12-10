// A linked worktree's own `.git` file names its record; Repair checks it before naming the folder.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The `gitdir:` link in `<worktreeDir>/.git`; null when it is missing, a folder, or unreadable. */
export async function readWorktreeGitFileLink(worktreeDir: string): Promise<string | null> {
  const text = await readFile(join(worktreeDir, '.git'), 'utf8').catch(() => null)
  return (text && /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim()) || null
}
