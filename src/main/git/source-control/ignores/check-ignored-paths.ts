import { lstat, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  encodeGitCheckIgnorePaths,
  GIT_CHECK_IGNORE_STDIN_ARGS,
  GIT_CHECK_IGNORE_TIMEOUT_MS,
  parseGitCheckIgnorePaths,
  splitGitCheckIgnorePathsByStdinBytes
} from '../../../../shared/git/paths/git-check-ignore-stdio'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { gitReportedPath } from '../git-pathspec'
import { resolveGitDir } from '../resolve-git-dir'
import { detectSparseCheckout } from '../../worktrees/sparse-checkout/worktree-sparse-state'
import {
  hasAncestorInSet,
  parentDirectoriesOf,
  withoutPathsInsideSubmodules
} from '../submodules/submodule-paths'

const PARENT_LSTAT_CONCURRENCY = 8
// Paths times index bytes: about 60 ms of scanning, well past the cost of one more Git process.
const INDEX_SCAN_WORTH_AVOIDING = 1_000_000_000

type CheckIgnoreOptions = GitRuntimeOptions & {
  noIndex?: boolean
  repositoryArgs?: readonly string[]
}

type GitExecError = Error & { stdout?: string; code?: number | string }

async function runCheckIgnoredPaths(
  worktreePath: string,
  relativePaths: string[],
  options: CheckIgnoreOptions
): Promise<string[]> {
  try {
    const args: string[] = [...(options.repositoryArgs ?? []), ...GIT_CHECK_IGNORE_STDIN_ARGS]
    if (options.noIndex) {
      args.push('--no-index')
    }
    const { stdout } = await gitExecFileAsync(args, {
      ...gitOptionsForWorktree(worktreePath, options),
      stdin: encodeGitCheckIgnorePaths(relativePaths),
      timeout: GIT_CHECK_IGNORE_TIMEOUT_MS
    })
    return parseGitCheckIgnorePaths(stdout)
  } catch (error) {
    const gitError = error as GitExecError
    if (gitError.code === 1) {
      return parseGitCheckIgnorePaths(gitError.stdout ?? '')
    }
    throw error
  }
}

async function runCheckIgnoredPathChunks(
  worktreePath: string,
  relativePaths: string[],
  options: CheckIgnoreOptions
): Promise<string[]> {
  const ignored = new Set<string>()
  for (const chunk of splitGitCheckIgnorePathsByStdinBytes(relativePaths)) {
    for (const ignoredPath of await runCheckIgnoredPaths(worktreePath, chunk, options)) {
      ignored.add(ignoredPath)
    }
  }
  return Array.from(ignored)
}

/** Git scans the whole index once per path. */
async function isIndexScanWorthAvoiding(
  worktreePath: string,
  pathCount: number,
  options: CheckIgnoreOptions
): Promise<boolean> {
  if (options.noIndex) {
    return false
  }
  const indexBytes = await resolveGitDir(worktreePath, options)
    .then((gitDir) => stat(join(gitDir, 'index')))
    .then(
      (stats) => stats.size,
      () => 0
    )
  return (
    pathCount * indexBytes > INDEX_SCAN_WORTH_AVOIDING &&
    // It may leave .gitignore files out, so all paths would need the index anyway.
    !(await detectSparseCheckout(worktreePath, options))
  )
}

/** Git reads a .gitignore marked skip-worktree from the index when it isn't on disk. */
async function mayHoldIgnoreRules(
  worktreePath: string,
  options: CheckIgnoreOptions
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      [...(options.repositoryArgs ?? []), 'ls-files', '-v', '-z', '--', ':(top,glob)**/.gitignore'],
      {
        ...gitOptionsForWorktree(worktreePath, options),
        timeout: GIT_CHECK_IGNORE_TIMEOUT_MS
      }
    )
    return /(?:^|\0)S /i.test(stdout)
  } catch {
    return true
  }
}

/** The index only exempts tracked paths from the rules, so only paths the rules match need it. */
async function runCheckIgnored(
  worktreePath: string,
  relativePaths: string[],
  options: CheckIgnoreOptions
): Promise<string[]> {
  if (!(await isIndexScanWorthAvoiding(worktreePath, relativePaths.length, options))) {
    return runCheckIgnoredPathChunks(worktreePath, relativePaths, options)
  }
  const [matched, rulesInIndex] = await Promise.all([
    runCheckIgnoredPathChunks(worktreePath, relativePaths, { ...options, noIndex: true }),
    mayHoldIgnoreRules(worktreePath, options)
  ])
  const suspects = rulesInIndex ? relativePaths : matched
  return suspects.length === 0 ? [] : runCheckIgnoredPathChunks(worktreePath, suspects, options)
}

/** Git accepts a path that is itself a symlink, but refuses anything below one. */
async function withoutPathsBeyondSymlinks(
  worktreePath: string,
  relativePaths: string[],
  options: GitRuntimeOptions
): Promise<string[]> {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  const gitPaths = relativePaths.map((path) => gitReportedPath(path, worktreePath, options))
  const parents = [...parentDirectoriesOf(gitPaths)]
  const isSymlink = await mapWithConcurrency(parents, PARENT_LSTAT_CONCURRENCY, (parent) =>
    lstat(join(hostWorktreePath, parent)).then(
      (stats) => stats.isSymbolicLink(),
      () => false
    )
  )
  const symlinks = new Set(parents.filter((_, index) => isSymlink[index]))
  return relativePaths.filter((_, index) => !hasAncestorInSet(gitPaths[index], symlinks))
}

export async function checkIgnoredPaths(
  worktreePath: string,
  relativePaths: string[],
  options: CheckIgnoreOptions = {}
): Promise<string[]> {
  if (relativePaths.length === 0) {
    return []
  }
  try {
    return await runCheckIgnored(worktreePath, relativePaths, options)
  } catch (error) {
    // Git rejects the whole batch for one path inside a submodule or below a symlink; look those up only after a failure.
    const checkable = await withoutPathsInsideSubmodules(worktreePath, relativePaths, options)
      .then((paths) => withoutPathsBeyondSymlinks(worktreePath, paths, options))
      .catch(() => relativePaths)
    if (checkable.length === relativePaths.length) {
      throw error
    }
    return runCheckIgnored(worktreePath, checkable, options)
  }
}

async function readExcludesFileSetting(
  repoPath: string,
  options: GitRuntimeOptions
): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--null', '--type=path', '--get', 'core.excludesFile'],
      gitOptionsForWorktree(repoPath, options)
    )
    return stdout.split('\0', 1)[0]
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) {
      return ''
    }
    throw error
  }
}

/** Git resolves a relative core.excludesFile against the work tree, so pin it to the repository's own. */
async function relativeExcludesFileArgs(
  repoPath: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const excludesFile = await readExcludesFileSetting(repoPath, options)
  if (!excludesFile || isAbsolute(excludesFile)) {
    return []
  }
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--show-toplevel'],
    gitOptionsForWorktree(repoPath, options)
  )
  return ['-c', `core.excludesFile=${stdout.replace(/\r?\n$/, '')}/${excludesFile}`]
}

/** Directories ignored by the user's global excludes or info/exclude; no checkout's .gitignore counts. */
export async function checkDirectoriesIgnoredOutsideGitignore(
  repoPath: string,
  commonDir: string,
  directories: readonly string[],
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  const excludesFileArgs = await relativeExcludesFileArgs(repoPath, options)
  // The trailing slash makes Git match `name/` rules without the directory existing in info/.
  const ignored = await runCheckIgnoredPathChunks(
    join(commonDir, 'info'),
    directories.map((directory) => `${directory}/`),
    {
      ...options,
      noIndex: true,
      repositoryArgs: [...excludesFileArgs, '--git-dir=..', '--work-tree=.']
    }
  )
  return ignored.map((directory) => directory.slice(0, -1))
}
