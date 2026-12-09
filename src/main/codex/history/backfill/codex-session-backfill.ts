import { link, lstat, mkdir } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  getCodexSessionBackfillStateDirPath,
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import {
  isCodexSessionRolloutPath,
  listCodexSessionBackfillFilesForDates
} from './codex-session-backfill-date'
import { runCodexSessionBackfillAndHealPass } from './codex-session-backfill-pass'
import type {
  CodexSessionBackfillOptions,
  CodexSessionBackfillPaths,
  CodexSessionBackfillScanProgress,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'

export { runCodexSessionBackfillAndHealPass }

let backgroundBackfillTask: Promise<CodexSessionBackfillSummary | null> | null = null

/** Custom CODEX_HOME users need history where their own codex resume looks. */
export function resolveCodexSessionBackfillPaths(
  systemCodexHomePathOverride?: string
): CodexSessionBackfillPaths {
  const stateDir = getCodexSessionBackfillStateDirPath()
  return {
    managedSessionsRoot: join(getOrcaManagedCodexHomePath(), 'sessions'),
    systemSessionsRoot: join(systemCodexHomePathOverride || getSystemCodexHomePath(), 'sessions'),
    markerPath: join(stateDir, 'backfill-complete.json')
  }
}

export function startCodexSessionBackfillInBackground(
  options: CodexSessionBackfillOptions = {},
  systemCodexHomePathOverride?: string
): Promise<CodexSessionBackfillSummary | null> {
  if (backgroundBackfillTask) {
    return backgroundBackfillTask
  }
  const task = runCodexSessionBackfillAndHealPass(
    resolveCodexSessionBackfillPaths(systemCodexHomePathOverride),
    options
  ).catch((error: unknown) => {
    console.warn('[codex-session-backfill] Background session backfill failed:', error)
    return null
  })
  backgroundBackfillTask = task
  void task.finally(() => {
    if (backgroundBackfillTask === task) {
      backgroundBackfillTask = null
    }
  })
  return task
}

/** Hardlink mutable rollouts without replacing existing targets; cross-volume snapshots cannot stay coherent. */
export async function backfillManagedCodexSessionsIntoSystemHome(
  paths: CodexSessionBackfillPaths,
  options: CodexSessionBackfillOptions = {},
  progress: CodexSessionBackfillScanProgress = { recentDates: [], truncated: false }
): Promise<CodexSessionBackfillSummary> {
  const summary: CodexSessionBackfillSummary = {
    stopped: false,
    scannedFiles: 0,
    linkedFiles: 0,
    copiedFiles: 0,
    skippedExistingFiles: 0,
    skippedArchivedFiles: 0,
    skippedUnexpectedFiles: 0,
    skippedSymlinkFiles: 0,
    skippedUnsupportedFilesystemFiles: 0,
    failedDirectories: 0,
    failedFiles: 0,
    failedHealAuditRecords: 0
  }
  const ensuredTargetDirectories = new Set<string>()
  const managedSessionsRootExists = await checkManagedSessionsRoot(paths, summary)
  if (managedSessionsRootExists) {
    for await (const managedSessionFilePath of listCodexSessionBackfillFilesForDates(
      paths.managedSessionsRoot,
      options,
      progress,
      () => {
        // Incomplete walks must remain retryable instead of certifying unreadable dates.
        summary.failedDirectories += 1
      }
    )) {
      if (options.shouldStop?.()) {
        // Opt-out permits at most the file mutation already in flight.
        summary.stopped = true
        break
      }
      summary.scannedFiles += 1
      if (!isCodexSessionRolloutPath(paths.managedSessionsRoot, managedSessionFilePath)) {
        summary.skippedUnexpectedFiles += 1
        continue
      }
      // Sequential async writes bound disk pressure without blocking UI or PTY work.
      await backfillOneManagedSessionFile(
        paths,
        managedSessionFilePath,
        summary,
        ensuredTargetDirectories,
        options.onHealCandidate
      )
    }
  }
  summary.scanTruncated = progress.truncated
  summary.stopped ||= options.shouldStop?.() === true
  return summary
}

export async function probeCodexBackfillTargetOrSkip(
  summary: CodexSessionBackfillSummary,
  systemSessionsRoot: string,
  source: string,
  target: string,
  onHealCandidate?: (targetPath: string) => void
): Promise<boolean> {
  const plainTarget = target.replace(/\.zst$/, '')
  const plain = await pathExists(plainTarget)
  const existingTarget = plain
    ? plainTarget
    : (await pathExists(`${plainTarget}.zst`))
      ? `${plainTarget}.zst`
      : null
  if (existingTarget) {
    summary.skippedExistingFiles += 1
    onHealCandidate?.(existingTarget)
    return true
  }
  const archivedRoot = join(dirname(systemSessionsRoot), 'archived_sessions')
  const name = basename(source).replace(/\.zst$/, '')
  const checks = await Promise.all(
    [join(archivedRoot, name), join(archivedRoot, `${name}.zst`)].map((p) =>
      lstat(p).then(
        () => 'archived' as const,
        (error: unknown) => (isDefinitiveAbsence(error) ? ('absent' as const) : ('error' as const))
      )
    )
  )
  if (checks.includes('archived')) {
    summary.skippedArchivedFiles = (summary.skippedArchivedFiles ?? 0) + 1
    return true
  }
  if (checks.includes('error')) {
    summary.failedFiles += 1
    return true
  }
  return false
}

async function checkManagedSessionsRoot(
  paths: CodexSessionBackfillPaths,
  summary: CodexSessionBackfillSummary
): Promise<boolean> {
  try {
    await lstat(paths.managedSessionsRoot)
    return true
  } catch (error) {
    if (isNotFoundError(error)) {
      return false
    }
    // Access failures cannot count as absence and incorrectly certify completion.
    summary.failedDirectories += 1
    return false
  }
}

async function backfillOneManagedSessionFile(
  paths: CodexSessionBackfillPaths,
  managedSessionFilePath: string,
  summary: CodexSessionBackfillSummary,
  ensuredTargetDirectories: Set<string>,
  onHealCandidate?: (targetPath: string) => void
): Promise<void> {
  if (await isSymbolicLink(managedSessionFilePath)) {
    // Bridge symlinks already point into the system home; materializing them could duplicate history.
    summary.skippedSymlinkFiles += 1
    return
  }
  const relativePath = relative(paths.managedSessionsRoot, managedSessionFilePath)
  const systemSessionFilePath = join(paths.systemSessionsRoot, relativePath)
  if (
    await probeCodexBackfillTargetOrSkip(
      summary,
      paths.systemSessionsRoot,
      managedSessionFilePath,
      systemSessionFilePath,
      onHealCandidate
    )
  ) {
    return
  }

  let linkAttempted = false
  try {
    const targetDirectory = dirname(systemSessionFilePath)
    if (!ensuredTargetDirectories.has(targetDirectory)) {
      await mkdir(targetDirectory, { recursive: true })
      ensuredTargetDirectories.add(targetDirectory)
    }
    linkAttempted = true
    const linked = await linkCodexRolloutUnlessHeld(managedSessionFilePath, () =>
      link(managedSessionFilePath, systemSessionFilePath)
    )
    if (linked === 'held') {
      // Being deleted with its workspace; left uncertified so a kept rollout is retried.
      summary.failedFiles += 1
      return
    }
    summary.linkedFiles += 1
    onHealCandidate?.(systemSessionFilePath)
  } catch (linkError) {
    if (linkAttempted && isExistsError(linkError)) {
      summary.skippedExistingFiles += 1
      onHealCandidate?.(systemSessionFilePath)
      return
    }
    if (isNotFoundError(linkError)) {
      ensuredTargetDirectories.delete(dirname(systemSessionFilePath))
    }
    if (linkAttempted && isUnsupportedHardlinkError(linkError)) {
      summary.skippedUnsupportedFilesystemFiles += 1
      return
    }
    summary.failedFiles += 1
  }
}

/** A broken symlink at the target still counts as taken. */
async function pathExists(entryPath: string): Promise<boolean> {
  try {
    await lstat(entryPath)
    return true
  } catch {
    return false
  }
}

async function isSymbolicLink(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isSymbolicLink()
  } catch {
    return false
  }
}

function isExistsError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST'
}

function isNotFoundError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

function isUnsupportedHardlinkError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EXDEV' || code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS'
}
