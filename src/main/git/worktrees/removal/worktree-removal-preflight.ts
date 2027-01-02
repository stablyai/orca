import { lstat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import {
  DIRTY_WORKTREE_REMOVAL_DETAIL,
  SUBMODULE_DIRTY_REMOVAL_DETAIL,
  SUBMODULE_REMOVAL_REFUSAL,
  UNCHECKED_REMOVAL_REFUSAL,
  uninitializedSubmoduleFileRefusal
} from '../../../../shared/worktree/removal/removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { forEachPorcelainV1Record } from '../../source-control/status/porcelain-v1-records'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { isAtOrInsideLink } from '../../../../shared/git/paths/git-shared-link-rows'
import type {
  GitWorktreeExecOptions,
  WorktreeRemovalPreflightOptions
} from '../worktree-operation-options'
import {
  WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
  getErrorCode,
  gitExecOptions
} from '../worktree-operation-options'
import { hasWorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { listHiddenTrackedEdits } from './hidden-tracked-edits'
import { readWorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'
import {
  SUBMODULE_CHECK_CONCURRENCY,
  type SubmoduleCheckout,
  findUninitializedSubmoduleFile,
  hasSubmoduleStore,
  hasUnpushedLocalCommits,
  readCheckoutIndex,
  readWorktreeSubmodules
} from './worktree-submodule-repositories'

export class WorktreeStatusRefusal extends Error {
  constructor(
    message: string,
    readonly stdout?: string,
    readonly rows?: readonly string[]
  ) {
    super(message)
  }
}

function checkoutExecution(
  worktreePath: string,
  host: GitExecOptions,
  adminDirectory?: string
): GitExecOptions {
  return adminDirectory
    ? {
        ...host,
        env: { ...process.env, GIT_DIR: join(worktreePath, '.git'), GIT_WORK_TREE: worktreePath }
      }
    : host
}

export async function assertRemovableSubmodules(
  worktreePath: string,
  mayForce: boolean,
  gitOptions: GitWorktreeExecOptions,
  adminDirectory?: string
): Promise<void> {
  const { hostWorktreePath, execution: host } = removalCheckExecution(worktreePath, gitOptions)
  const execution = checkoutExecution(worktreePath, host, adminDirectory)
  let gitDir: string | undefined
  let submodules: RemovalSubmodules | null
  try {
    gitDir = adminDirectory ?? (await resolveGitDir(worktreePath, gitOptions))
    submodules = await readRemovalSubmodules(hostWorktreePath, execution, gitDir)
  } catch (error) {
    if (execution.signal?.aborted) {
      throw error
    }
    if (gitDir) {
      try {
        await lstat(gitDir)
      } catch (statError) {
        if (getErrorCode(statError) === 'ENOENT') {
          throw statError
        }
      }
    }
    // Callers take a plain "not a git repository" error for an orphan and delete on; a refusal stops them.
    throw new WorktreeStatusRefusal(
      `${UNCHECKED_REMOVAL_REFUSAL} Git reported: ${readGitCommandFailureStderr(error)?.trim() || errorMessage(error)}`
    )
  }
  if (submodules?.onlyFile) {
    throw new WorktreeStatusRefusal(uninitializedSubmoduleFileRefusal(submodules.onlyFile))
  }
  if (
    submodules &&
    (!mayForce || !(await canForceRemoveWorktreeSubmodules(hostWorktreePath, gitDir, host)))
  ) {
    throw new Error(SUBMODULE_REMOVAL_REFUSAL)
  }
}

export async function assertWorktreeCleanForRemoval(
  worktreePath: string,
  force = false,
  options: WorktreeRemovalPreflightOptions = {},
  adminDirectory?: string
): Promise<void> {
  const {
    ignoredUntrackedPaths = [],
    discardSubmoduleWork = false,
    onlyShownChanges = false,
    toleratedRows,
    ...gitOptions
  } = options
  if (force && discardSubmoduleWork) {
    return
  }

  if (force) {
    return assertRemovableSubmodules(worktreePath, true, gitOptions, adminDirectory)
  }
  const { hostWorktreePath, execution: host } = removalCheckExecution(worktreePath, gitOptions)
  const execution = checkoutExecution(worktreePath, host, adminDirectory)
  // Native Windows deletion bypasses Git's refusal, so a failed probe must stop it here.
  const windowsSubmodules = adminDirectory
    ? await readRemovalSubmodules(worktreePath, execution, adminDirectory)
    : null
  // Elsewhere a failed probe leaves the decision to Git's refusal and the delete-slot recheck.
  const readSubmodules = async (): Promise<(RemovalSubmodules & { gitDir: string }) | null> => {
    if (adminDirectory) {
      return windowsSubmodules && { ...windowsSubmodules, gitDir: adminDirectory }
    }
    const gitDir = await resolveGitDir(worktreePath, gitOptions)
    const found = await readRemovalSubmodules(hostWorktreePath, execution, gitDir).catch(() => null)
    return found && { ...found, gitDir }
  }
  // Every verdict needs both reads; in WSL each one is a wsl.exe start, so they overlap.
  const submodulesRead = readSubmodules()
  const dirtyDetail = async () => {
    const submodules = await submodulesRead
    if (submodules?.onlyFile) {
      return uninitializedSubmoduleFileRefusal(submodules.onlyFile)
    }
    return submodules ? SUBMODULE_DIRTY_REMOVAL_DETAIL : DIRTY_WORKTREE_REMOVAL_DETAIL
  }
  const useNullTerminatedStatus = onlyShownChanges || ignoredUntrackedPaths.length > 0
  const assertCleanStatus = async (): Promise<void> => {
    const { stdout } = await gitExecFileAsync(
      cleanStatusArgs(useNullTerminatedStatus, onlyShownChanges),
      execution
    ).catch(async (error: unknown) => {
      // A partial status listing is not an orphan-checkout diagnostic.
      if (
        error instanceof Error &&
        'stdout' in error &&
        typeof error.stdout === 'string' &&
        /^(?:[ MADRCUT][ MADRCUT]|\?\?) /.test(error.stdout)
      ) {
        throw new WorktreeStatusRefusal(`${await dirtyDetail()} ${error.message}`)
      }
      await submodulesRead
      throw error
    })
    const rows = useNullTerminatedStatus
      ? getBlockingUntrackedStatusEntries(stdout, ignoredUntrackedPaths).filter(
          (row) => !toleratedRows?.has(row)
        )
      : undefined
    const blockingStatus = rows?.join('\n') ?? stdout
    if (blockingStatus.trim()) {
      throw new WorktreeStatusRefusal(await dirtyDetail(), blockingStatus, rows)
    }
  }
  await assertCleanStatus()
  // Removal forces past Git's submodule refusal only if no submodule work is lost; else refuse before teardown.
  const submodules = await submodulesRead
  if (!submodules || onlyShownChanges) {
    return
  }
  if (submodules.onlyFile) {
    throw new WorktreeStatusRefusal(uninitializedSubmoduleFileRefusal(submodules.onlyFile))
  }
  // `host` carries no GIT_DIR, which would point every submodule read at the parent.
  if (!(await canForceRemoveWorktreeSubmodules(hostWorktreePath, submodules.gitDir, host))) {
    throw new Error(SUBMODULE_REMOVAL_REFUSAL)
  }
  if (adminDirectory) {
    // No Git check follows on Windows, so status reads last: it shows an edit made during the scan.
    await assertCleanStatus()
  }
}

/**
 * Rechecked inside the delete slot after Git refuses a submodule checkout: force is safe only when
 * no submodule work would be lost and the checkout is still clean.
 */
export async function recheckSubmoduleCheckoutBeforeForce(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const { hostWorktreePath, execution } = removalCheckExecution(worktreePath, options)
  if (
    !(await canForceRemoveWorktreeSubmodules(
      hostWorktreePath,
      await resolveGitDir(worktreePath, options),
      execution
    ))
  ) {
    return false
  }
  // Status reads last: a submodule commit made during the scan shows here as a moved gitlink.
  const status = await gitExecFileAsync(booleanCleanStatusArgs(), execution).catch(() => null)
  return status !== null && !status.stdout.trim()
}

/** Git removes files under uninitialized gitlinks unasked, so an unforced removal looks again last. */
export async function assertNoUninitializedSubmoduleFile(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  const { hostWorktreePath, execution } = removalCheckExecution(worktreePath, options)
  // Spares repositories without submodules the index read.
  if (await isWorktreePathMissing(join(hostWorktreePath, '.gitmodules'))) {
    return
  }
  // A failed probe leaves the decision to Git, which diagnoses broken checkouts.
  const found = await readRemovalSubmodules(hostWorktreePath, execution, null).catch(() => null)
  if (found?.onlyFile) {
    throw new WorktreeStatusRefusal(uninitializedSubmoduleFileRefusal(found.onlyFile))
  }
}

function removalCheckExecution(
  worktreePath: string,
  options: GitWorktreeExecOptions
): { hostWorktreePath: string; execution: GitExecOptions } {
  return {
    hostWorktreePath: resolveWorktreeHostPath(worktreePath, options) ?? worktreePath,
    execution: {
      ...gitExecOptions(worktreePath, options),
      timeout: options.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
    }
  }
}

// A minimal stat check can miss a same-size replacement with a preserved mtime before deletion.
export const REMOVAL_STAT_ARGS = [
  '-c',
  'core.checkStat=default',
  '-c',
  'core.trustctime=true'
] as const

// Git's own check obeys status.showUntrackedFiles, so "no" would let it delete new files.
export const UNFORCED_WORKTREE_REMOVE_ARGS = [
  ...REMOVAL_STAT_ARGS,
  '-c',
  'status.showUntrackedFiles=normal',
  'worktree',
  'remove'
] as const

function cleanStatusArgs(nullTerminated: boolean, onlyShownChanges: boolean): string[] {
  return [
    ...REMOVAL_STAT_ARGS,
    '-c',
    'core.quotePath=false',
    'status',
    '--porcelain',
    ...(nullTerminated ? ['-z'] : []),
    '--untracked-files=all',
    // User ignore-submodules config must not hide edits from the dirty check.
    ...(onlyShownChanges ? [] : ['--ignore-submodules=none'])
  ]
}

function booleanCleanStatusArgs(): string[] {
  return [
    ...REMOVAL_STAT_ARGS,
    'status',
    '--porcelain',
    '--untracked-files=normal',
    '--no-renames',
    '--ignore-submodules=none'
  ]
}

/**
 * True only when `git worktree remove --force` loses no submodule work: every checked-out submodule
 * is clean and holds no at-risk ignored files, and no submodule repository has unpushed local commits.
 */
async function canForceRemoveWorktreeSubmodules(
  hostWorktreePath: string,
  adminDirectory: string,
  execution: GitExecOptions
): Promise<boolean> {
  // One deadline for the whole check; finding work also aborts the checks still running.
  const refused = new AbortController()
  const signal = AbortSignal.any([
    refused.signal,
    AbortSignal.timeout(WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS),
    ...(execution.signal ? [execution.signal] : [])
  ])
  const bounded = { ...execution, signal }
  const losesNoWork = async (): Promise<boolean> => {
    const submodules = await readWorktreeSubmodules(hostWorktreePath, adminDirectory, bounded)
    if (!submodules) {
      return false
    }
    const checks = [
      ...submodules.checkouts.map(
        (checkout) => () => hasSubmoduleCheckoutLocalWork(checkout, bounded)
      ),
      ...[...submodules.repositories].map(
        (repository) => () => hasUnpushedLocalCommits(repository, bounded)
      )
    ]
    await forEachWithConcurrency(checks, SUBMODULE_CHECK_CONCURRENCY, async (losesWork) => {
      if (!signal.aborted && (await losesWork())) {
        refused.abort()
      }
    })
    return !signal.aborted
  }
  try {
    // File reads take no signal, so the wait itself must end at the deadline.
    return await waitForPromiseWithSignal(losesNoWork(), signal)
  } catch {
    return false
  } finally {
    // A failed check rejects early; stop the remaining workers from spawning Git processes.
    refused.abort()
  }
}

/** Parent status defers to each submodule's own ignore and untracked-files config, so check it directly. */
async function hasSubmoduleCheckoutLocalWork(
  { path: checkout, hasHiddenFiles }: SubmoduleCheckout,
  execution: GitExecOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(booleanCleanStatusArgs(), {
    ...execution,
    cwd: checkout
  })
  if (stdout.trim()) {
    return true
  }
  if (hasHiddenFiles) {
    const { paths } = await listHiddenTrackedEdits(
      checkout,
      execution,
      WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
      'require-complete'
    )
    if (paths.length) {
      return true
    }
  }
  // Git never deleted ignored files inside submodules (it refused the removal), so refuse rather than lose them.
  const ignoredFiles = await readWorktreeAtRiskLocalFiles({
    worktreePath: checkout,
    mainCheckoutPath: null,
    gitOptions: {
      wslDistro: execution.wslDistro,
      signal: execution.signal,
      admissionTier: execution.admissionTier
    }
  })
  return hasWorktreeAtRiskLocalFiles(ignoredFiles)
}

type RemovalSubmodules = {
  /** Set when no submodule repository exists, only a file in the folder of one that is not initialized. */
  onlyFile?: string
}

/**
 * Git's own refusal test: submodule repositories under the admin directory, or a gitlink checked out with its `.git`.
 * Also finds files in uninitialized submodule folders, which neither that test nor status sees.
 */
async function readRemovalSubmodules(
  hostWorktreePath: string,
  execution: GitExecOptions,
  adminDirectory: string | null
): Promise<RemovalSubmodules | null> {
  if (adminDirectory && (await hasSubmoduleStore(adminDirectory))) {
    return {}
  }
  const { gitlinks } = await readCheckoutIndex(execution)
  let file: string | null = null
  for (const gitlink of gitlinks) {
    const submodule = join(hostWorktreePath, gitlink)
    if (!(await isWorktreePathMissing(join(submodule, '.git')))) {
      return {}
    }
    try {
      file ??= await findUninitializedSubmoduleFile(submodule)
    } catch (error) {
      // Status shows a file in place of the folder; an unreadable folder still counts.
      if (!isDefinitiveAbsence(error)) {
        return {}
      }
    }
  }
  return file ? { onlyFile: relative(hostWorktreePath, file).split(sep).join('/') } : null
}

/** Whether an unpopulated gitlink may have lost its checkout: submodules were initialized here, so it can't be told from a deinitialized one. */
export async function mayMissSubmoduleCheckout(
  worktreePath: string,
  gitOptions: GitWorktreeExecOptions,
  adminDirectory: string
): Promise<boolean> {
  if (!(await hasSubmoduleStore(adminDirectory))) {
    return false
  }
  const { execution } = removalCheckExecution(worktreePath, gitOptions)
  const { gitlinks } = await readCheckoutIndex(
    checkoutExecution(worktreePath, execution, adminDirectory)
  )
  for (const gitlink of gitlinks) {
    if (await isWorktreePathMissing(join(worktreePath, gitlink, '.git'))) {
      return true
    }
  }
  return false
}

/** Exclude only the untracked shared links tolerated by the caller. */
function getBlockingUntrackedStatusEntries(
  status: string,
  ignoredUntrackedPaths: readonly string[]
): string[] {
  const ignored = ignoredUntrackedPaths
    .map((entry) =>
      entry
        .trim()
        .replace(/^[\\/]+/, '')
        .replace(/\\/g, '/')
    )
    .filter((entry) => entry && !entry.split('/').includes('..'))
  const blocking: string[] = []
  forEachPorcelainV1Record(status, (entry, originalPath) => {
    if (entry.startsWith('?? ') && isAtOrInsideLink(entry.slice(3), ignored)) {
      return
    }
    blocking.push(originalPath ? `${entry.slice(0, 3)}${originalPath} -> ${entry.slice(3)}` : entry)
  })
  return blocking
}
