import { join, resolve as resolvePath } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { lstat, readFileBytes, realpath } from '../../../filesystem/asar-transparent-fs'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import type { WorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { createAbortError } from '../../command-runner/process-capture/abort-error'
import { openDirectory } from '../../../../shared/open-directory'
import { withRepositoryGitCause } from '../../repository-git-cause'
import { listAutostashedEdits } from './autostashed-edits'
import { listHiddenTrackedEdits } from './hidden-tracked-edits'
import { findUnsavedRepositories, NESTED_CHECK_TIME_MS } from './nested-repositories'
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
const DEFAULT_DEADLINE_MS = 8_000
const MAX_LISTED_PATHS = 5_000
const MAX_VISITED_ENTRIES = 1_000
const MAX_COMPARED_BYTES = 32 * 1024 * 1024
const MAX_COMPARED_FILE_BYTES = 4 * 1024 * 1024
const SAMPLE_PATH_LIMIT = 3
const MAX_RETURNED_PATHS = 200

/** saved: a copy survives removal; unsaved: removal loses it; unknown: a budget or deadline cut the check. */
type EntryVerdict = 'saved' | 'unsaved' | 'unknown'
type ComparisonBudget = {
  entries: number
  bytes: number
  signal: AbortSignal
  worktreeRealPath: string
  /** Absolute paths already reported as repositories. */
  repositories: ReadonlySet<string>
}

/**
 * Ignored files `git worktree remove` would delete that the main checkout has no identical copy of,
 * plus tracked edits hidden from `git status` or set aside by a paused rebase or merge.
 * Regenerable output and symlinks are never at risk; the git listing and the file comparisons each get the deadline.
 */
export async function readWorktreeAtRiskLocalFiles(args: {
  worktreePath: string
  /** Identical copies here are recoverable; null counts every ignored file and skips hidden tracked edits. */
  mainCheckoutPath: string | null
  /** Cleanup keeps every tracked edit, even if the main checkout has an identical copy. */
  protectTrackedEdits?: boolean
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
        // Submodule removal checks hidden edits separately.
        args.mainCheckoutPath === null
          ? { paths: [], complete: true }
          : listHiddenTrackedEdits(
              args.worktreePath,
              args.gitOptions,
              deadlineMs,
              args.protectTrackedEdits ? 'cleanup' : 'best-effort'
            ),
        listAutostashedEdits(args.worktreePath, args.gitOptions, deadlineMs, MAX_LISTED_PATHS)
      ])
  )
  const unsavedEdits = new Set(hiddenEdits.paths)
  const repositories = await findUnsavedRepositories(args.worktreePath, listing.directories, {
    ...args.gitOptions,
    signal: abortSignalWithTimeout(parentSignal, NESTED_CHECK_TIME_MS)
  })
  // Autostashed edits are absent from disk, even when both checkouts have identical files.
  const summarize = (paths: string[], complete: boolean) => ({
    ...summarizeAtRiskPaths(
      [...new Set([...repositories, ...autostash.paths, ...paths])],
      repositories,
      complete && hiddenEdits.complete && autostash.complete
    ),
    ...(unsavedEdits.size || autostash.paths.size || !hiddenEdits.complete || !autostash.complete
      ? { trackedEdits: true as const }
      : {})
  })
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
    return summarize(args.mainCheckoutPath === null ? listing.paths : [], false)
  }
  if (args.mainCheckoutPath === null) {
    return summarize(listedPaths, listing.complete)
  }
  const worktreeRealPath = await Promise.race([
    realpath(args.worktreePath).catch(() => args.worktreePath),
    deadline
  ])
  const budget: ComparisonBudget = {
    entries: MAX_VISITED_ENTRIES,
    bytes: MAX_COMPARED_BYTES,
    signal,
    worktreeRealPath: worktreeRealPath === 'unknown' ? args.worktreePath : worktreeRealPath,
    repositories: new Set(repositories.map((path) => resolvePath(args.worktreePath, path)))
  }
  const atRiskPaths = args.protectTrackedEdits ? [...hiddenEdits.paths] : []
  const compare = args.protectTrackedEdits ? listedPaths : [...hiddenEdits.paths, ...listedPaths]
  let unverified = false
  for (const relativePath of compare) {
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
      atRiskPaths.push(relativePath)
    } else if (verdict === 'unknown') {
      unverified = true
    } else {
      unsavedEdits.delete(relativePath)
    }
  }
  if (parentSignal?.aborted) {
    throw createAbortError()
  }
  return summarize(atRiskPaths, listing.complete && !unverified)
}

/** `paths` leaves out regenerable output; `directories` is every wholly ignored folder. */
export async function listIgnoredPaths(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  timeoutMs = DEFAULT_DEADLINE_MS
): Promise<{ paths: string[]; directories: string[]; complete: boolean }> {
  const paths: string[] = []
  const directories: string[] = []
  const addPath = (relativePath: string): boolean => {
    if (relativePath.endsWith('/')) {
      directories.push(relativePath)
    }
    if (relativePath && paths.length < MAX_LISTED_PATHS && !isRegenerablePath(relativePath)) {
      paths.push(relativePath)
    }
    // Files past their limit must not hide the folders listed after them.
    return Math.min(paths.length, directories.length) >= MAX_LISTED_PATHS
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
    return { paths, directories, complete: paths.length < MAX_LISTED_PATHS }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    // A deadline, byte cap or git failure leaves the unlisted rest unknown, never safe.
    return { paths, directories, complete: false }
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
    // Reported on its own, so its folder is at risk only for what else it holds.
    if (budget.repositories.has(resolvePath(worktreeEntry))) {
      return 'saved'
    }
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
    const mainInfo = await lstat(resolvedMainFile)
    if (!mainInfo.isFile() || mainInfo.size !== size) {
      return 'unsaved'
    }
    if (size > MAX_COMPARED_FILE_BYTES || size * 2 > budget.bytes) {
      return 'unknown'
    }
    budget.bytes -= size * 2
    const [worktreeContent, mainContent] = await Promise.all([
      readFileBytes(worktreeFile, { signal: budget.signal }),
      readFileBytes(resolvedMainFile, { signal: budget.signal })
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
  repositories: readonly string[],
  complete: boolean
): WorktreeAtRiskLocalFiles {
  const nested = new Set(repositories)
  const rank = (relativePath: string): number =>
    nested.has(relativePath) ? 0 : /(^|\/)\.env[^/]*\/?$/.test(relativePath) ? 1 : 2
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
    ...(nested.size ? { repositories: sorted.slice(0, nested.size) } : {}),
    complete
  }
}
