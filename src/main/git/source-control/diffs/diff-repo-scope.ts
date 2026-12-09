import { realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'

/** Where a diff's two sides live: the repo holding the file, and the file's path inside it. */
export type DiffRepoScope = { worktreePath: string; filePath: string; oldPath?: string }

/** A folder workspace nests its repos: a file's diff belongs to the repo holding it, never the folder. */
export async function resolveDiffRepoScope(
  worktreePath: string,
  filePath: string,
  oldPath: string | undefined,
  options: GitRuntimeOptions
): Promise<DiffRepoScope> {
  const unscoped = { worktreePath, filePath, ...(oldPath === undefined ? {} : { oldPath }) }
  // WSL UNC worktrees spell Git's POSIX root differently; leave their scope alone.
  if ((await isRepoRoot(worktreePath)) || isWslUncPath(worktreePath)) {
    return unscoped
  }
  const file = await repoPathFor(worktreePath, filePath, options)
  if (!file) {
    return unscoped
  }
  const old = oldPath === undefined ? null : await repoPathFor(worktreePath, oldPath, options)
  // A rename's two sides must be read in one repo, or neither is retargeted.
  return oldPath === undefined || old?.root === file.root
    ? {
        worktreePath: file.root,
        filePath: file.relativePath,
        ...(old ? { oldPath: old.relativePath } : {})
      }
    : unscoped
}

async function repoPathFor(
  worktreePath: string,
  relativePath: string,
  options: GitRuntimeOptions
): Promise<{ root: string; relativePath: string } | null> {
  const absolute = path.resolve(worktreePath, relativePath)
  const nearest = await nearestExistingDir(path.dirname(absolute))
  const probe = nearest ? await containingRepo(nearest.dir, worktreePath, options) : null
  if (!nearest || !probe) {
    return null
  }
  // Both sides are real paths, so no path spelling has to match.
  const descent = path.relative(probe.root, nearest.dir)
  if (descent === '..' || descent.startsWith(`..${path.sep}`) || path.isAbsolute(descent)) {
    return null
  }
  const relativeToRepo = path.posix.join(
    descent.split(path.sep).join('/'),
    ...nearest.missing,
    path.basename(absolute)
  )
  return { root: probe.root, relativePath: relativeToRepo }
}

/** The closest directory that exists, and the names between it and `dir` (a staged rename removes them). */
async function nearestExistingDir(dir: string): Promise<{ dir: string; missing: string[] } | null> {
  const missing: string[] = []
  for (let current = dir; ; current = path.dirname(current)) {
    const real = await realpath(current).catch(() => null)
    if (real) {
      return { dir: real, missing }
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return null
    }
    missing.unshift(path.basename(current))
  }
}

/** The work tree holding `dir`, only when it sits inside the workspace: an ancestor repo is not its scope. */
async function containingRepo(
  dir: string,
  workspaceRoot: string,
  options: GitRuntimeOptions
): Promise<{ root: string } | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--show-toplevel'],
      gitReadOptionsForWorktree(dir, options)
    )
    // A WSL-routed Git names a drive repo in its guest spelling (`/mnt/c/...`).
    const reported = translateWslOutputPath(stdout.replace(/\r?\n$/, ''), dir, options)
    const root = await realpath(reported).catch(() => null)
    return root && (await insideWorkspace(root, workspaceRoot)) ? { root } : null
  } catch {
    return null
  }
}

/** Skip the rev-parse probe when the workspace root is already a repo, checked out or a linked worktree. */
async function isRepoRoot(worktreePath: string): Promise<boolean> {
  return stat(path.join(worktreePath, '.git')).then(
    () => true,
    () => false
  )
}

/** Compare real paths: macOS reports `/private/var` where the workspace was opened as `/var`. */
async function insideWorkspace(root: string, workspaceRoot: string): Promise<boolean> {
  const workspace = await realpath(path.resolve(workspaceRoot)).catch(() => null)
  return workspace !== null && root !== workspace && isDescendantOrEqualExact(root, workspace)
}
