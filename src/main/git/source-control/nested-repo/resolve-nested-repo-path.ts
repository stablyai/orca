import { join, posix, relative, sep } from 'node:path'
import { realpathAcrossWslDriveMount } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isDescendantOrEqualAsync } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { joinWslUncGitPath, parseWslUncPath } from '../../../../shared/file-access/wsl-paths'

/**
 * The canonical directory of the repo `repoSubpath` names inside `worktreePath` (a nested repo or
 * submodule), or null when the subpath is malformed or resolves, through symlinks, outside the
 * worktree. Run git in the returned path, so a link retargeted after the check cannot redirect it.
 * An absent or empty subpath is the worktree itself, returned unchanged with no filesystem I/O.
 * Typed `unknown` because IPC callers are unvalidated.
 */
export async function resolveNestedRepoPath(
  worktreePath: string,
  repoSubpath: unknown
): Promise<string | null> {
  if (repoSubpath === undefined || repoSubpath === '') {
    return worktreePath
  }
  const wslRoot = isWslRoot(worktreePath)
  if (typeof repoSubpath !== 'string' || !isWellFormedRepoSubpath(repoSubpath, wslRoot)) {
    return null
  }
  try {
    // WSL UNC paths spell Linux-only name characters (`:`, `?`) as U+F000 stand-ins.
    const repoPath = wslRoot
      ? (joinWslUncGitPath(worktreePath, repoSubpath) ?? worktreePath)
      : join(worktreePath, ...repoSubpath.split('/'))
    const [realRepo, realRoot] = await Promise.all([
      realpathAcrossWslDriveMount(repoPath),
      realpathAcrossWslDriveMount(worktreePath)
    ])
    return (await containedRelativePath(realRoot, realRepo)) === null ? null : realRepo
  } catch {
    return null
  }
}

/** Whether `worktreePath` is a WSL UNC root, whose names follow Linux rules, not Windows ones. */
export function isWslRoot(worktreePath: string): boolean {
  return process.platform === 'win32' && parseWslUncPath(worktreePath) !== null
}

/**
 * Whether `repoSubpath` is a '/'-separated relative path (as git prints) of plain segments. On a
 * native Windows root, `\` and `:` are separator, drive or stream syntax and are refused; on POSIX
 * and WSL roots they are legal name characters.
 */
export function isWellFormedRepoSubpath(repoSubpath: string, wslRoot = false): boolean {
  if (repoSubpath.includes('\0') || repoSubpath.startsWith('/')) {
    return false
  }
  if (process.platform === 'win32' && !wslRoot && /[\\:]/.test(repoSubpath)) {
    return false
  }
  return repoSubpath.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
}

/**
 * `target` relative to `root` ('/'-separated, '' when equal), or null when it lies outside. Both
 * must already be realpaths. WSL UNC paths compare their Linux tail case-sensitively, unlike the
 * case-folding Windows containment check.
 */
export async function containedRelativePath(root: string, target: string): Promise<string | null> {
  const rootWsl = process.platform === 'win32' ? parseWslUncPath(root) : null
  const targetWsl = process.platform === 'win32' ? parseWslUncPath(target) : null
  if (rootWsl || targetWsl) {
    if (!rootWsl || !targetWsl || rootWsl.distro.toLowerCase() !== targetWsl.distro.toLowerCase()) {
      return null
    }
    const rel = posix.relative(rootWsl.linuxPath, targetWsl.linuxPath)
    return rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel) ? null : rel
  }
  if (!(await isDescendantOrEqualAsync(target, root))) {
    return null
  }
  const rel = relative(root, target).split(sep).join('/')
  // A Unicode-equivalent spelling can pass containment yet not relativize cleanly.
  return rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel) ? null : rel
}
