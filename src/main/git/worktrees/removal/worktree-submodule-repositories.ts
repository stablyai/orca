import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { CHECKPOINT_REFS_PREFIX } from '../../../native-chat/checkpoints/git/git-checkpoint-env'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { isValidGitDirectory } from '../../source-control/resolve-git-dir'
import { getErrorCode } from '../worktree-operation-options'
import { isHiddenTrackedFile } from './hidden-tracked-edits'
import { SYSTEM_FILE_NAMES } from './regenerable-local-paths'

// Bounds the Git processes one removal check runs at once across submodules.
export const SUBMODULE_CHECK_CONCURRENCY = 4
// Past this many submodule directories the scan gives up and Git's refusal stands.
const MAX_SCANNED_DIRECTORIES = 10_000
// Past this many entries without a file, an uninitialized submodule folder counts as holding one.
const MAX_UNINITIALIZED_ENTRIES = 1_000
// A deinitialized parent removes nested checkouts, so never chdir to a recorded core.worktree.
const GIT_DIR_ARGS = ['--git-dir=.', '--work-tree=.'] as const

type RepositoryScan = { repositories: Set<string>; directories: number }

export type SubmoduleCheckout = { path: string; hasHiddenFiles: boolean }

/** What `git worktree remove --force` would delete beyond the worktree's own files. */
type WorktreeSubmodules = {
  checkouts: SubmoduleCheckout[]
  repositories: Set<string>
}

/**
 * Every checked-out submodule, and every submodule repository under the worktree's admin directory
 * (initialized, deinitialized or nested) or inside its checkout; null when the scan cannot vouch for them.
 */
export async function readWorktreeSubmodules(
  hostWorktreePath: string,
  adminDirectory: string,
  execution: GitExecOptions
): Promise<WorktreeSubmodules | null> {
  const deletedRoots = await Promise.all([realpath(hostWorktreePath), realpath(adminDirectory)])
  const [checkoutRoot, adminRoot] = deletedRoots
  const scan: RepositoryScan = { repositories: new Set(), directories: 0 }
  if (!(await collectStoredRepositories(adminRoot, scan))) {
    return null
  }
  // Repositories embedded in, or relocated by, a checkout are reachable only through its gitlinks.
  const checkouts: SubmoduleCheckout[] = []
  let level = [checkoutRoot]
  while (level.length > 0) {
    const found = await mapWithConcurrency(level, SUBMODULE_CHECK_CONCURRENCY, async (checkout) => {
      const { gitlinks, hasHiddenFiles } = await readCheckoutIndex({ ...execution, cwd: checkout })
      if (checkout !== checkoutRoot) {
        checkouts.push({ path: checkout, hasHiddenFiles })
      }
      return readCheckedOutSubmodules(checkout, gitlinks, execution.wslDistro)
    })
    level = []
    for (const { submodule, repository } of found.flat()) {
      if (++scan.directories > MAX_SCANNED_DIRECTORIES) {
        return null
      }
      level.push(submodule)
      if (
        deletedRoots.some((root) => isPathInsideOrEqual(root, repository)) &&
        !(await addRepository(repository, scan))
      ) {
        return null
      }
    }
  }
  return { checkouts, repositories: scan.repositories }
}

/**
 * True when a non-tag ref (HEAD, branches, stash, notes, tool refs) or an entry of the HEAD, refs/stash
 * or local branch reflogs is not reachable from the remote-tracking refs. Known limit: a commit only a
 * local tag reaches is not protected. A chat checkpoint that adds nothing to its parent counts as that parent.
 */
export async function hasUnpushedLocalCommits(
  repository: string,
  execution: GitExecOptions
): Promise<boolean> {
  const repositoryExecution = { ...execution, cwd: repository }
  // A glob without wildcards implies a trailing /*, so the bracket matches refs/stash exactly.
  const { stdout: reflogCommits } = await gitExecFileAsync(
    [
      ...GIT_DIR_ARGS,
      'rev-list',
      '--walk-reflogs',
      'HEAD',
      '--branches',
      '--glob=refs/stas[h]',
      '--'
    ],
    repositoryExecution
  )
  if (!(await reachesUnpushedCommit(reflogCommits, [], repositoryExecution))) {
    return false
  }
  const checkpointHistory = await readCheckpointHistory(repositoryExecution)
  return (
    checkpointHistory === null ||
    reachesUnpushedCommit(
      `${checkpointHistory.join('\n')}\n${reflogCommits}`,
      [`--exclude=${CHECKPOINT_REFS_PREFIX}/*`],
      repositoryExecution
    )
  )
}

async function reachesUnpushedCommit(
  commits: string,
  excludeArgs: readonly string[],
  execution: GitExecOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    [
      ...GIT_DIR_ARGS,
      'rev-list',
      '--stdin',
      '--max-count=1',
      '--exclude=refs/tags/*',
      ...excludeArgs,
      '--all',
      '--not',
      '--remotes'
    ],
    { ...execution, stdin: commits }
  )
  return stdout.trim() !== ''
}

/**
 * Every checkpoint commit, with its single parent in place of one that has the parent's tree;
 * null when there is none to replace.
 */
async function readCheckpointHistory(execution: GitExecOptions): Promise<string[] | null> {
  const { stdout } = await gitExecFileAsync(
    [
      ...GIT_DIR_ARGS,
      'for-each-ref',
      '--format=%(objectname) %(tree) %(parent)',
      CHECKPOINT_REFS_PREFIX
    ],
    execution
  )
  const checkpoints = stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [commit = '', tree = '', parent = '', ...otherParents] = line.split(' ')
      return { commit, tree, parent: otherParents.length === 0 ? parent : '' }
    })
  const children = checkpoints.filter(({ tree, parent }) => tree && parent)
  if (children.length === 0) {
    return null
  }
  const { stdout: parentTrees } = await gitExecFileAsync(
    [...GIT_DIR_ARGS, 'cat-file', '--batch-check=%(objectname)'],
    { ...execution, stdin: children.map(({ parent }) => `${parent}^{tree}\n`).join('') }
  )
  const trees = parentTrees.split(/\r?\n/)
  const parentOfUnchanged = new Map(
    children
      .filter(({ tree }, index) => tree === trees[index])
      .map(({ commit, parent }) => [commit, parent])
  )
  return parentOfUnchanged.size === 0
    ? null
    : checkpoints.map(({ commit }) => parentOfUnchanged.get(commit) ?? commit)
}

/** The checkout's checked-out gitlinks and their repositories; the marker reads run together. */
async function readCheckedOutSubmodules(
  checkout: string,
  gitlinks: string[],
  wslDistro: string | undefined
): Promise<{ submodule: string; repository: string }[]> {
  const submodules = gitlinks.map((gitlink) => join(checkout, gitlink))
  const repositories = await Promise.all(
    submodules.map((submodule) => readSubmoduleRepository(submodule, wslDistro))
  )
  return submodules.flatMap((submodule, index) => {
    const repository = repositories[index]
    return repository === null ? [] : [{ submodule, repository }]
  })
}

/** Repository directory of a checked-out gitlink, or null when it is not checked out. */
async function readSubmoduleRepository(
  submodule: string,
  wslDistro: string | undefined
): Promise<string | null> {
  const marker = join(submodule, '.git')
  const entry = await lstat(marker).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!entry) {
    // Status cannot see files under an uninitialized gitlink, but the forced remove deletes them.
    const file = await findUninitializedSubmoduleFile(submodule)
    if (file) {
      throw new Error(`Uninitialized submodule directory is not empty: ${file}`)
    }
    return null
  }
  if (entry.isDirectory()) {
    return realpath(marker)
  }
  const gitdir = entry.isFile() ? parseGitdirMarkerPayload(await readFile(marker, 'utf8')) : null
  const resolved = gitdir ? resolveGitMetadataPath(submodule, gitdir, { wslDistro }) : null
  if (!resolved) {
    throw new Error(`Unreadable submodule marker: ${marker}`)
  }
  return realpath(resolved)
}

/**
 * The first file in an uninitialized submodule folder, or the folder itself when the search is cut short.
 * As elsewhere in a checkout, links, system files and empty folders hold nothing a removal would lose.
 */
export async function findUninitializedSubmoduleFile(submodule: string): Promise<string | null> {
  const root = await lstat(submodule).catch((error: unknown) => {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  })
  if (!root || root.isSymbolicLink()) {
    return null
  }
  const directories = [submodule]
  let visited = 0
  // Grows while it is walked, so files near the top are found first.
  for (const directory of directories) {
    for (const entry of await readDirectoryEntries(directory)) {
      if (++visited > MAX_UNINITIALIZED_ENTRIES) {
        return submodule
      }
      if (entry.isDirectory()) {
        directories.push(join(directory, entry.name))
      } else if (!entry.isSymbolicLink() && !SYSTEM_FILE_NAMES.has(entry.name)) {
        return join(directory, entry.name)
      }
    }
  }
  return null
}

async function addRepository(repository: string, scan: RepositoryScan): Promise<boolean> {
  if (scan.repositories.has(repository)) {
    return true
  }
  // A submodule's own linked worktrees would lose their administrative directories too.
  if ((await readDirectoryEntries(join(repository, 'worktrees'))).length > 0) {
    return false
  }
  scan.repositories.add(repository)
  return collectStoredRepositories(repository, scan)
}

/** Git counts only a folder named `modules`; an unreadable path still counts, so removal stays refused. */
export async function hasSubmoduleStore(gitDirectory: string): Promise<boolean> {
  try {
    return (await stat(join(gitDirectory, 'modules'))).isDirectory()
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

async function collectStoredRepositories(
  gitDirectory: string,
  scan: RepositoryScan
): Promise<boolean> {
  return (
    !(await hasSubmoduleStore(gitDirectory)) ||
    collectRepositories(join(gitDirectory, 'modules'), scan)
  )
}

/** Slash-separated submodule names nest plain directories, so descend until a repository is found. */
async function collectRepositories(directory: string, scan: RepositoryScan): Promise<boolean> {
  for (const entry of await readDirectoryEntries(directory)) {
    // Git's recursive delete removes links without following them.
    if (entry.isSymbolicLink()) {
      continue
    }
    // Name directories hold only directories; a file means a repository Git no longer recognizes.
    if (!entry.isDirectory()) {
      return false
    }
    if (++scan.directories > MAX_SCANNED_DIRECTORIES) {
      return false
    }
    const child = join(directory, entry.name)
    const found = (await isValidGitDirectory(child))
      ? await addRepository(child, scan)
      : await collectRepositories(child, scan)
    if (!found) {
      return false
    }
  }
  return true
}

async function readDirectoryEntries(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return []
    }
    throw error
  }
}

/** Detect hidden entries during the gitlink scan so ordinary checkouts need no extra Git child. */
export async function readCheckoutIndex(
  execution: GitExecOptions
): Promise<{ gitlinks: string[]; hasHiddenFiles: boolean }> {
  const { cwd, env, wslDistro, signal, admissionTier, timeout } = execution
  const gitlinks: string[] = []
  let hasHiddenFiles = false
  const readEntry = (entry: string): void => {
    if (entry.startsWith('160000 ', 2)) {
      gitlinks.push(entry.slice(entry.indexOf('\t') + 1))
    } else if (!hasHiddenFiles && isHiddenTrackedFile(entry)) {
      hasHiddenFiles = true
    }
  }
  let carry = ''
  await gitStreamStdout(['ls-files', '-v', '--stage', '-z'], {
    cwd,
    env,
    wslDistro,
    signal,
    admissionTier,
    timeoutMs: timeout,
    // Only gitlink paths are retained, so index size is not a memory risk.
    maxBuffer: Number.MAX_SAFE_INTEGER,
    maxStderrBuffer: 64 * 1024,
    onStdout: (chunk) => {
      const entries = (carry + chunk).split('\0')
      carry = entries.pop() ?? ''
      entries.forEach(readEntry)
    }
  })
  readEntry(carry)
  return { gitlinks, hasHiddenFiles }
}
