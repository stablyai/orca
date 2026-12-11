import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { translateWslOutputPath } from '../../../git/command-runner/host-routing/wsl-path-translation'

/**
 * The directory a runtime git command reads: the worktree itself, or a repository inside it.
 *
 * Why a separate helper: every runtime git command resolves a worktree selector to one absolute
 * path. A workspace can hold independent repositories (a nested checkout, a vendored tree) that the
 * selector never names, and a plugin asks for one by a root-relative path (`repoPath`). Joining it
 * here keeps the containment rule in one place instead of at each command.
 *
 * Containment is checked twice, on both sides resolved: a symlink inside the workspace can point
 * outside it, and Git would then read the target's repository — file contents included. The named
 * directory must also be a repository root: Git run from a plain subdirectory walks up to the
 * enclosing repository, so the diff would silently report that repository's view of the subpath.
 * The resolution is asynchronous because this runs on the Electron main thread.
 *
 * @param worktreePath the resolved worktree root
 * @param repoPath root-relative repository path; absent or empty reads the worktree itself
 * @throws when the path is absolute, climbs out of the worktree, is missing, escapes it through a
 *   symlink, or is not the top level of its own repository
 */
export async function gitRepoRootFor(
  worktreePath: string,
  repoPath: string | undefined,
  options: { wslDistro?: string } = {}
): Promise<string> {
  if (repoPath === undefined || repoPath === '') {
    return worktreePath
  }
  if (isAbsolute(repoPath) || repoPath.includes('\\')) {
    throw new Error('invalid_repo_path')
  }
  const root = await canonicalWorktreePath(worktreePath)
  // One trailing separator, so a filesystem root (`/`) still prefixes its own children.
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`
  const joined = normalize(join(root, repoPath))
  // Containment, not prefix equality: `/work/app-2` must not pass for `/work/app`.
  if (joined !== root && !joined.startsWith(rootPrefix)) {
    throw new Error('invalid_repo_path')
  }
  const real = await canonicalWorktreePath(joined)
  // A symlink whose target is outside the workspace passes the text check above but not this one.
  if (real !== root && !real.startsWith(rootPrefix)) {
    throw new Error('invalid_repo_path')
  }
  if (!(await isRepositoryRoot(real))) {
    throw new Error('invalid_repo_path')
  }
  // A repository whose config moves its worktree elsewhere (core.worktree) would run every git
  // command against that directory instead of the one containment just approved.
  if (!(await isItsOwnWorktree(real, options))) {
    throw new Error('invalid_repo_path')
  }
  return real
}

/**
 * Whether Git, run in `dir`, names that same directory as its worktree. `core.worktree` can move a
 * repository's worktree to any path: the `.git` layout checks above still pass, so only Git's own
 * resolution answers where its commands would actually run. A bare repository has no worktree and
 * answers nothing, which is likewise not a directory a diff or a write may address.
 */
async function isItsOwnWorktree(dir: string, options: { wslDistro?: string }): Promise<boolean> {
  try {
    // Probe with the same Git the diff and status calls run: a WSL-owned repository answers in the
    // guest's spelling, which only the same router can translate back.
    const { stdout } = await gitExecFileAsync(['rev-parse', '--show-toplevel'], {
      cwd: dir,
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
    })
    // Strip only the line terminator: a directory name may legitimately end in a space.
    const reported = stdout.replace(/(?:\r?\n)+$/, '')
    // WSL Git answers in the guest's spelling; translate it before comparing host paths.
    const translated = translateWslOutputPath(reported, dir, options)
    return (await canonicalWorktreePath(translated)) === dir
  } catch {
    return false
  }
}

/** A path Git may run in, as the filesystem resolves it; a missing one is an invalid repository. */
async function canonicalWorktreePath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    throw new Error('invalid_repo_path')
  }
}

/** Whether a resolved repository root is the workspace root itself, `.` and `pkg/..` included. */
export async function isWorktreeRootPath(worktreePath: string, repoRoot: string): Promise<boolean> {
  return (await canonicalWorktreePath(worktreePath)) === (await canonicalWorktreePath(repoRoot))
}

/**
 * Whether `dir` is the top level of its own repository: a `.git` directory, or a `.git` file naming
 * a linked worktree's or a submodule's gitdir, that passes Git's `is_git_directory` rule (see
 * {@link hasRepositoryLayout}). An empty `.git` directory is not a repository — Git walks up from
 * it, which is the outcome this check prevents.
 */
async function isRepositoryRoot(dir: string): Promise<boolean> {
  const dotGit = join(dir, '.git')
  try {
    const info = await stat(dotGit)
    if (info.isDirectory()) {
      return await hasRepositoryLayout(dotGit)
    }
    if (!info.isFile()) {
      return false
    }
    // Strip only the line terminator: a gitdir pathname may end in spaces.
    const text = (await readFile(dotGit, 'utf8')).replace(/\r?\n$/, '')
    const match = /^gitdir:[ \t]?(.*)$/m.exec(text)
    // The shared resolver translates guest-rooted (.git written inside WSL) pointers on Windows,
    // the same way repository discovery reads them.
    const gitDir = match ? resolveGitMetadataPath(dir, match[1]) : null
    return gitDir !== null && (await hasRepositoryLayout(gitDir))
  } catch {
    return false
  }
}

/**
 * Whether `gitDir` is a Git directory by Git's `is_git_directory` rule: HEAD is a file, and the
 * directory's common directory — its own, or the one `commondir` names for a linked worktree —
 * holds `objects/` and `refs/`. HEAD alone would accept a hand-made `.git/HEAD`, which is how a
 * plain subdirectory of an enclosing repository could pass for the top of its own.
 */
async function hasRepositoryLayout(gitDir: string): Promise<boolean> {
  try {
    const head = await readFile(join(gitDir, 'HEAD'), 'utf8').catch(() => null)
    // Head must be what Git itself accepts: a symref below refs/, or a full object id. A file
    // holding anything else is not a repository marker; Git would walk up to an enclosing one.
    const headText = head?.trim() ?? ''
    if (!/^ref:\s*refs\//.test(headText) && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(headText)) {
      return false
    }
    const common = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => null)
    // The resolver strips the line terminator itself; `trim()` would also eat a legal trailing space.
    const commonDir = common === null ? gitDir : resolveGitMetadataPath(gitDir, common)
    if (commonDir === null) {
      return false
    }
    const objects = await stat(join(commonDir, 'objects'))
    const refs = await stat(join(commonDir, 'refs'))
    return objects.isDirectory() && refs.isDirectory()
  } catch {
    return false
  }
}
