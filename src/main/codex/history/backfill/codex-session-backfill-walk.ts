import { link, lstat, mkdir } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import {
  isCodexSessionRolloutPath,
  listCodexSessionBackfillFilesForDates
} from './codex-session-backfill-date'
import type {
  CodexSessionBackfillOptions,
  CodexSessionBackfillPaths,
  CodexSessionBackfillScanProgress,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'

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
      options.onProgress?.()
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
  const archivedPaths = [join(archivedRoot, name), join(archivedRoot, `${name}.zst`)]
  const checks = await Promise.all(
    archivedPaths.map((p) =>
      lstat(p).then(
        () => 'archived' as const,
        (error: unknown) => (isDefinitiveAbsence(error) ? ('absent' as const) : ('error' as const))
      )
    )
  )
  const archivedTarget = archivedPaths[checks.indexOf('archived')]
  if (archivedTarget) {
    summary.skippedArchivedFiles = (summary.skippedArchivedFiles ?? 0) + 1
    onHealCandidate?.(archivedTarget)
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
