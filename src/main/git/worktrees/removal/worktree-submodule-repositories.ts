import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { isValidGitDirectory } from '../../source-control/resolve-git-dir'
import { getErrorCode } from '../worktree-operation-options'
import { isHiddenTrackedFile } from './hidden-tracked-edits'

// Bounds the Git processes one removal check runs at once across submodules.
export const SUBMODULE_CHECK_CONCURRENCY = 4
// Past this many submodule directories the scan gives up and Git's refusal stands.
const MAX_SCANNED_DIRECTORIES = 10_000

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
  if (!(await collectRepositories(join(adminRoot, 'modules'), scan))) {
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
 * local tag reaches is not protected.
 */
export async function hasUnpushedLocalCommits(
  repository: string,
  execution: GitExecOptions
): Promise<boolean> {
  // A deinitialized parent removes nested checkouts, so never chdir to a recorded core.worktree.
  const repositoryExecution = { ...execution, cwd: repository }
  const gitDirArgs = ['--git-dir=.', '--work-tree=.']
  // A glob without wildcards implies a trailing /*, so the bracket matches refs/stash exactly.
  const { stdout: reflogCommits } = await gitExecFileAsync(
    [
      ...gitDirArgs,
      'rev-list',
      '--walk-reflogs',
      'HEAD',
      '--branches',
      '--glob=refs/stas[h]',
      '--'
    ],
    repositoryExecution
  )
  const { stdout } = await gitExecFileAsync(
    [
      ...gitDirArgs,
      'rev-list',
      '--stdin',
      '--max-count=1',
      '--exclude=refs/tags/*',
      '--all',
      '--not',
      '--remotes'
    ],
    { ...repositoryExecution, stdin: reflogCommits }
  )
  return stdout.trim() !== ''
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
    if ((await readDirectoryEntries(submodule)).length > 0) {
      throw new Error(`Uninitialized submodule directory is not empty: ${submodule}`)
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

async function addRepository(repository: string, scan: RepositoryScan): Promise<boolean> {
  if (scan.repositories.has(repository)) {
    return true
  }
  // A submodule's own linked worktrees would lose their administrative directories too.
  if ((await readDirectoryEntries(join(repository, 'worktrees'))).length > 0) {
    return false
  }
  scan.repositories.add(repository)
  return collectRepositories(join(repository, 'modules'), scan)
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
