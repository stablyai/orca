import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import type { WorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { createAbortError } from '../../command-runner/process-capture/abort-error'
import { openDirectory } from '../../../../shared/open-directory'
import { readGitAdminFile } from '#shared/git/metadata/git-common-directory'
import { isFullGitObjectId } from '../../refs/resolution/commit-object-ref'
import { withRepositoryGitCause } from '../../repository-git-cause'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { listHiddenTrackedEdits } from './hidden-tracked-edits'
import { isRegenerableEntry, isRegenerablePath } from './regenerable-local-paths'
import {
  dropProjectOutputPaths,
  isProjectFileEntry,
  isProjectOutputDirectoryName
} from './msbuild-project-output'

// --directory collapses wholly ignored directories (node_modules/) into one row.
const LIST_IGNORED_ARGS = [
  'ls-files',
  '-z',
  '--others',
  '--ignored',
  '--exclude-standard',
  '--directory',
  '--no-empty-directory'
]
// Where a paused rebase or merge keeps the stash commit of the edits --autostash set aside.
const AUTOSTASH_FILES = ['rebase-merge/autostash', 'rebase-apply/autostash', 'MERGE_AUTOSTASH']
const DEFAULT_DEADLINE_MS = 8_000
const MAX_LISTED_PATHS = 5_000
const MAX_VISITED_ENTRIES = 1_000
const MAX_COMPARED_BYTES = 32 * 1024 * 1024
const MAX_COMPARED_FILE_BYTES = 4 * 1024 * 1024
const SAMPLE_PATH_LIMIT = 3
const MAX_RETURNED_PATHS = 200

/** saved: a copy survives removal; unsaved: removal loses it; unknown: a budget or deadline cut the check. */
type EntryVerdict = 'saved' | 'unsaved' | 'unknown'
type PathListing = { paths: string[]; complete: boolean }
type ComparisonBudget = {
  entries: number
  bytes: number
  signal: AbortSignal
  worktreeRealPath: string
}

/**
 * Ignored files `git worktree remove` would delete that the main checkout has no identical copy of,
 * plus tracked edits hidden from `git status`, or set aside by a paused rebase or merge.
 * Regenerable output and symlinks are never at risk; the git listing and the file comparisons each get the deadline.
 */
export async function readWorktreeAtRiskLocalFiles(args: {
  worktreePath: string
  /** Identical copies here are recoverable; null counts every ignored file and skips hidden tracked edits. */
  mainCheckoutPath: string | null
  gitOptions?: GitRuntimeOptions
  deadlineMs?: number
}): Promise<WorktreeAtRiskLocalFiles> {
  const parentSignal = args.gitOptions?.signal
  if (parentSignal?.aborted) {
    throw createAbortError()
  }
  const deadlineMs = args.deadlineMs ?? DEFAULT_DEADLINE_MS
  // Git's own timer starts after admission, so queueing behind other git work cannot cut the listing short.
  const [listing, hiddenEdits, autostash] = await withRepositoryGitCause(
    args.worktreePath,
    args.gitOptions ?? {},
    { family: 'status', reason: 'at-risk-files', cache: 'uncached' },
    () =>
      Promise.all([
        listIgnoredPaths(args.worktreePath, args.gitOptions, deadlineMs),
        // Submodule removal passes null and refuses on any result; hidden edits only warn.
        args.mainCheckoutPath === null
          ? []
          : listHiddenTrackedEdits(args.worktreePath, args.gitOptions, deadlineMs),
        args.mainCheckoutPath === null
          ? { paths: [], complete: true }
          : listAutostashedPaths(args.worktreePath, args.gitOptions, deadlineMs)
      ])
  )
  const signal = abortSignalWithTimeout(parentSignal, deadlineMs)
  // File reads cannot all take a signal; racing the deadline keeps a stalled mount from hanging the scan.
  const deadline = new Promise<'unknown'>((resolve) => {
    if (signal.aborted) {
      resolve('unknown')
    }
    signal.addEventListener('abort', () => resolve('unknown'), { once: true })
  })
  const listedPaths = await Promise.race([
    dropProjectOutputPaths(args.worktreePath, listing.paths, signal),
    deadline
  ])
  if (listedPaths === 'unknown') {
    if (parentSignal?.aborted) {
      throw createAbortError()
    }
    // With a main checkout, only compared paths are at risk; the rest stay unverified.
    return summarizeAtRiskPaths(
      args.mainCheckoutPath === null ? listing.paths : autostash.paths,
      false
    )
  }
  if (args.mainCheckoutPath === null) {
    return summarizeAtRiskPaths(listedPaths, listing.complete)
  }
  const worktreeRealPath = await Promise.race([
    realpath(args.worktreePath).catch(() => args.worktreePath),
    deadline
  ])
  const budget: ComparisonBudget = {
    entries: MAX_VISITED_ENTRIES,
    bytes: MAX_COMPARED_BYTES,
    signal,
    worktreeRealPath: worktreeRealPath === 'unknown' ? args.worktreePath : worktreeRealPath
  }
  // The file on disk no longer holds these edits, so comparing it with the main checkout proves nothing.
  const atRiskPaths = new Set(autostash.paths)
  let unverified = false
  for (const relativePath of [...listedPaths, ...hiddenEdits]) {
    if (!hasBudgetLeft(budget)) {
      unverified = true
      break
    }
    const verdict = await Promise.race([
      readEntryVerdict(
        join(args.worktreePath, relativePath),
        join(args.mainCheckoutPath, relativePath),
        budget
      ),
      deadline
    ])
    if (verdict === 'unsaved') {
      atRiskPaths.add(relativePath)
    } else if (verdict === 'unknown') {
      unverified = true
    }
  }
  if (parentSignal?.aborted) {
    throw createAbortError()
  }
  return summarizeAtRiskPaths(
    [...atRiskPaths],
    listing.complete && autostash.complete && !unverified
  )
}

async function listIgnoredPaths(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  timeoutMs: number
): Promise<PathListing> {
  const paths: string[] = []
  const addPath = (relativePath: string): boolean => {
    if (relativePath.length > 0 && !isRegenerablePath(relativePath)) {
      paths.push(relativePath)
    }
    return paths.length >= MAX_LISTED_PATHS
  }
  let carry = ''
  try {
    const result = await gitStreamStdout(LIST_IGNORED_ARGS, {
      cwd: worktreePath,
      wslDistro: options.wslDistro,
      admissionTier: options.admissionTier ?? 'background',
      preferWslDirectGit: true,
      ...(options.signal ? { signal: options.signal } : {}),
      timeoutMs,
      onStdout: (chunk) => {
        const records = (carry + chunk).split('\0')
        carry = records.pop() ?? ''
        return records.some(addPath)
      }
    })
    if (!result.stoppedEarly && carry.length > 0) {
      addPath(carry)
    }
    return { paths, complete: !result.stoppedEarly }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    // A deadline, byte cap or git failure leaves the unlisted rest unknown, never safe.
    return { paths, complete: false }
  }
}

async function readAutostashCommit(
  worktreePath: string,
  options: GitRuntimeOptions,
  signal: AbortSignal
): Promise<string | undefined> {
  const gitDir = await resolveGitDir(worktreePath, options)
  const stashes = await Promise.all(
    AUTOSTASH_FILES.map((file) => readGitAdminFile(join(gitDir, file), signal))
  )
  return stashes.find((oid) => oid !== null)?.trim()
}

/** Removing the worktree can drop the only pointer to these edits. Only absent markers mean no stash. */
async function listAutostashedPaths(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  timeoutMs: number
): Promise<PathListing> {
  try {
    const signal = abortSignalWithTimeout(options.signal, timeoutMs)
    const stash = await waitForPromiseWithSignal(
      readAutostashCommit(worktreePath, options, signal),
      signal
    )
    if (stash === undefined) {
      return { paths: [], complete: true }
    }
    if (!isFullGitObjectId(stash)) {
      return { paths: [], complete: false }
    }
    const { stdout } = await gitExecFileAsync(
      // -m also compares with the stashed index, for staged edits the file on disk no longer had.
      ['diff-tree', '-m', '-r', '-z', '--name-only', '--no-renames', '--no-commit-id', stash, '--'],
      {
        ...gitReadOptionsForWorktree(worktreePath, options),
        admissionTier: options.admissionTier ?? 'background',
        timeout: timeoutMs
      }
    )
    return { paths: [...new Set(stdout.split('\0').filter(Boolean))], complete: true }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return { paths: [], complete: false }
  }
}

async function readEntryVerdict(
  worktreeEntry: string,
  mainEntry: string,
  budget: ComparisonBudget
): Promise<EntryVerdict> {
  if (!spendBudgetEntry(budget)) {
    return 'unknown'
  }
  let info
  try {
    info = await lstat(worktreeEntry)
  } catch {
    // Git or the directory walk just saw it; a miss means a race or a path UTF-8 decoding mangled.
    return 'unknown'
  }
  // Removal unlinks a symlink without touching its target.
  if (info.isSymbolicLink()) {
    return 'saved'
  }
  if (info.isDirectory()) {
    return readDirectoryVerdict(worktreeEntry, mainEntry, budget)
  }
  return info.isFile() ? readFileVerdict(worktreeEntry, info.size, mainEntry, budget) : 'saved'
}

async function readDirectoryVerdict(
  worktreeDirectory: string,
  mainDirectory: string,
  budget: ComparisonBudget
): Promise<EntryVerdict> {
  try {
    let hasProjectFile = false
    // Held until the listing ends, since the project file may come after them.
    const projectOutputNames: string[] = []
    // Streamed so a huge directory costs at most the entry budget (Windows lists it in full).
    for await (const child of await openDirectory(worktreeDirectory)) {
      if (isRegenerableEntry(child.name, child.isDirectory())) {
        if (!spendBudgetEntry(budget)) {
          return 'unknown'
        }
        continue
      }
      if (child.isDirectory() && isProjectOutputDirectoryName(child.name)) {
        projectOutputNames.push(child.name)
        continue
      }
      hasProjectFile ||= await isProjectFileEntry(worktreeDirectory, child)
      const verdict = await readEntryVerdict(
        join(worktreeDirectory, child.name),
        join(mainDirectory, child.name),
        budget
      )
      if (verdict !== 'saved') {
        return verdict
      }
    }
    // Build output beside a project file is regenerable; without one it is compared like any entry.
    for (const name of projectOutputNames) {
      if (hasProjectFile) {
        if (!spendBudgetEntry(budget)) {
          return 'unknown'
        }
        continue
      }
      const verdict = await readEntryVerdict(
        join(worktreeDirectory, name),
        join(mainDirectory, name),
        budget
      )
      if (verdict !== 'saved') {
        return verdict
      }
    }
    return 'saved'
  } catch {
    return 'unknown'
  }
}

async function readFileVerdict(
  worktreeFile: string,
  size: number,
  mainFile: string,
  budget: ComparisonBudget
): Promise<EntryVerdict> {
  let resolvedMainFile
  try {
    resolvedMainFile = await realpath(mainFile)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'unsaved' : 'unknown'
  }
  // A main-checkout symlink into this worktree is no copy: removal deletes what it points at.
  if (isPathInsideOrEqual(budget.worktreeRealPath, resolvedMainFile)) {
    return 'unsaved'
  }
  try {
    const mainInfo = await stat(resolvedMainFile)
    if (!mainInfo.isFile() || mainInfo.size !== size) {
      return 'unsaved'
    }
    if (size > MAX_COMPARED_FILE_BYTES || size * 2 > budget.bytes) {
      return 'unknown'
    }
    budget.bytes -= size * 2
    const [worktreeContent, mainContent] = await Promise.all([
      readFile(worktreeFile, { signal: budget.signal }),
      readFile(resolvedMainFile, { signal: budget.signal })
    ])
    return worktreeContent.equals(mainContent) ? 'saved' : 'unsaved'
  } catch {
    return 'unknown'
  }
}

function spendBudgetEntry(budget: ComparisonBudget): boolean {
  budget.entries -= 1
  return budget.entries >= 0 && !budget.signal.aborted
}

function hasBudgetLeft(budget: ComparisonBudget): boolean {
  return budget.entries > 0 && !budget.signal.aborted
}

function summarizeAtRiskPaths(
  paths: readonly string[],
  complete: boolean
): WorktreeAtRiskLocalFiles {
  const rank = (relativePath: string): number => (/(^|\/)\.env[^/]*\/?$/.test(relativePath) ? 0 : 1)
  const sorted = [...paths].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      left.split('/').length - right.split('/').length ||
      left.localeCompare(right)
  )
  return {
    count: paths.length,
    samplePaths: sorted.slice(0, SAMPLE_PATH_LIMIT),
    paths: sorted.slice(0, MAX_RETURNED_PATHS),
    complete
  }
}
