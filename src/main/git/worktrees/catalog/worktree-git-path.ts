/**
 * `git rev-parse --git-path <relative>` for a per-worktree file, read from the worktree's own `.git`
 * instead of starting Git in a WSL project. Null when the link isn't one this can
 * read, so the caller falls back to Git.
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve, win32 } from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { wslDrivePathUnderRoots } from '../../../wsl/filesystem/wsl-automount-roots'

// Git keeps these per worktree; everything else under the git dir (`hooks/`, `info/`, `objects/`,
// `refs/`, `config`, `packed-refs`, …) lives in the common dir, which only real Git resolves.
const PER_WORKTREE_ENTRIES: ReadonlySet<string> = new Set([
  'orca',
  'HEAD',
  'ORIG_HEAD',
  'FETCH_HEAD',
  'MERGE_HEAD',
  'index',
  'logs'
])

export async function readWorktreeGitPath(
  worktreePath: string,
  relativePath: string,
  automountRoots: readonly string[]
): Promise<string | null> {
  if (!PER_WORKTREE_ENTRIES.has(relativePath.split('/')[0] ?? '')) {
    return null
  }
  const gitdir = await readGitDir(worktreePath, automountRoots)
  // A stale or pruned link: real Git reports it, where a write here would recreate half of it.
  if (!gitdir || !(await directoryExists(gitdir))) {
    return null
  }
  // A drive or UNC git dir keeps Windows separators wherever this runs.
  const joinPath = /^([A-Za-z]:|[\\/]{2})/.test(gitdir) ? win32.join : join
  return joinPath(gitdir, ...relativePath.split('/'))
}

async function readGitDir(
  worktreePath: string,
  automountRoots: readonly string[]
): Promise<string | null> {
  const dotGit = join(worktreePath, '.git')
  let link: string
  try {
    if ((await stat(dotGit)).isDirectory()) {
      return dotGit
    }
    link = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim() ?? ''
  } catch {
    return null
  }
  if (!link) {
    return null
  }
  if (/^[A-Za-z]:[\\/]/.test(link)) {
    return win32.normalize(link)
  }
  if (/^[\\/]{2}/.test(link)) {
    return resolve(worktreePath, link)
  }
  if (!/^[\\/]/.test(link)) {
    // Git resolves a relative link from the physical checkout, so `..` leaves a symlink's target.
    // Try the path as opened first so a subst or mapped drive keeps its letter.
    const logical = resolve(worktreePath, link)
    return (await directoryExists(logical))
      ? logical
      : resolve(await realpath(worktreePath).catch(() => worktreePath), link)
  }
  // WSL Git wrote the distro's view: a drive under its mount root, or a folder inside the distro.
  const drive = wslDrivePathUnderRoots(link, automountRoots)
  if (drive) {
    return drive
  }
  const distro = parseWslUncPath(worktreePath)?.distro
  return distro ? toWindowsWslUncPath(link, distro) : null
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}
