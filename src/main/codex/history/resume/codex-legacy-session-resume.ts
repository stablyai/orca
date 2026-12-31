import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import {
  type AiVaultPrepareSessionResumeArgs,
  type AiVaultPrepareSessionResumeResult,
  isPerAccountManagedCodexHome
} from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  appendCodexSessionHealAuditRecord,
  createCodexSessionBackfillAuditWriter
} from '../rollouts/codex-session-ledger-stream'
import {
  AtomicNoReplaceUnsupportedError,
  copyCodexRolloutWithoutOverwrite
} from '../rollouts/codex-rollout-copy'
import { resolveCodexSessionBackfillPaths } from '../backfill/codex-session-backfill-paths'
import { codexDatedRolloutRelativePath, codexHomeRolloutRelativePath } from './codex-rollout-layout'
import { sameFile } from '../bridges/codex-legacy-session-copy-name-ops'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import {
  settleLegacySessionCopyName,
  swapLegacySessionCopy
} from '../bridges/codex-legacy-session-copy'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { legacyCopyLocks } from '../bridges/codex-legacy-session-copy-lock-holder'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'

const RETRYABLE_RESUME_ERROR =
  'Orca could not safely move this legacy Codex session into your system Codex home. Retry resume; if it still fails, check that both Codex session folders are readable and writable.'

const materializations = new Map<string, Promise<void>>()

/** A resume must not find a legacy copy's name missing just because a swap is moving it. */
export async function settleLegacySessionCopyBeforeResume(
  transcriptPath: string | undefined,
  managedHome: string
): Promise<void> {
  if (!transcriptPath?.trim()) {
    return
  }
  const relativePath = codexDatedRolloutRelativePath(
    join(managedHome, 'sessions'),
    resolve(transcriptPath)
  )
  if (relativePath) {
    // A copy left moved aside keeps its bytes; resuming without its name would start a new chat.
    await settleLegacySessionCopyName({ managedHome, relativePath }).catch((error: unknown) => {
      throw new Error(RETRYABLE_RESUME_ERROR, { cause: error })
    })
  }
}

export async function prepareLegacySharedCodexSessionResume(
  args: AiVaultPrepareSessionResumeArgs,
  options: {
    isHostSystemDefaultRealHomeSelected: () => boolean
    getSelectedHostAccountCodexHomePath?: () => Promise<string | null>
    legacyCodexHomePath?: string
    /** Where legacy sessions move to; the history-source setting can point it away from ~/.codex. */
    systemCodexHomePath?: string
    /** An account restart follows, which swaps only when the account doesn't hold the rollout. */
    leaveSwapToAccountRestart?: boolean
  }
): Promise<AiVaultPrepareSessionResumeResult> {
  if (args.agent !== 'codex' || args.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return { useRealCodexHome: false }
  }
  if (args.codexHome ? isPerAccountManagedCodexHome(args.codexHome) : args.followSelectedAccount) {
    const selected = await resolveSelectedAccountCodexHomeForResume(args, options)
    return selected ?? { useRealCodexHome: false }
  }
  const paths = resolveCodexSessionBackfillPaths(options.systemCodexHomePath)
  const legacyCodexHomePath = options.legacyCodexHomePath ?? dirname(paths.managedSessionsRoot)
  if (!args.codexHome || !sameRuntimePath(args.codexHome, legacyCodexHomePath)) {
    return { useRealCodexHome: false }
  }
  const managedSessionsRoot = join(legacyCodexHomePath, 'sessions')
  const sourcePath = resolve(args.filePath)
  // Codex canonicalizes CODEX_HOME, so Windows transcripts can carry a \\?\ prefix (#27200).
  const relativePath = codexDatedRolloutRelativePath(managedSessionsRoot, sourcePath)
  if (relativePath && !options.leaveSwapToAccountRestart) {
    // Before Codex starts, so this resume can't be writing the copy as it's swapped.
    await swapLegacySessionCopyBeforeCodex({ managedHome: legacyCodexHomePath, relativePath })
  }
  if (!options.isHostSystemDefaultRealHomeSelected()) {
    return { useRealCodexHome: false }
  }
  const rolloutPath = codexHomeRolloutRelativePath(legacyCodexHomePath, sourcePath)
  if (!rolloutPath) {
    throw new Error(RETRYABLE_RESUME_ERROR)
  }
  const targetPath = join(dirname(paths.systemSessionsRoot), rolloutPath)
  const key = `${normalizeRuntimePathForComparison(sourcePath)}\0${normalizeRuntimePathForComparison(targetPath)}`
  let task = materializations.get(key)
  if (!task) {
    task = materializeLegacyRollout(sourcePath, targetPath, paths.auditLogPath)
    materializations.set(key, task)
    void task.then(
      () => {
        if (materializations.get(key) === task) {
          materializations.delete(key)
        }
      },
      () => {
        if (materializations.get(key) === task) {
          materializations.delete(key)
        }
      }
    )
  }

  try {
    await task
  } catch (error) {
    console.warn('[codex-legacy-session-resume] Targeted session migration failed:', error)
    throw new Error(RETRYABLE_RESUME_ERROR, { cause: error })
  }
  return { useRealCodexHome: true }
}

// The Codex about to start takes the coordination lock this swap's hold would otherwise keep.
async function swapLegacySessionCopyBeforeCodex(args: {
  managedHome: string
  relativePath: string
}): Promise<void> {
  try {
    await swapLegacySessionCopy(args)
  } finally {
    await legacyCopyLocks.releaseIfIdle()
  }
}

/** Explicit account restarts must move the verified rollout before changing credentials. */
export async function prepareCodexAccountRestartResume(args: {
  sourceHome: string
  transcriptPath: string
  targetHome: string
  checkNamed?: () => Promise<void>
  systemCodexHomePath: string
  /** Installs nothing when the rollout can't be hard linked. */
  hardlinkOnly?: boolean
}): Promise<string> {
  if (sameRuntimePath(args.sourceHome, args.targetHome)) {
    return args.targetHome
  }
  const sourcePath = resolve(args.transcriptPath)
  const rolloutPath = codexHomeRolloutRelativePath(args.sourceHome, sourcePath)
  if (!rolloutPath) {
    throw new Error(RETRYABLE_RESUME_ERROR)
  }
  const paths = resolveCodexSessionBackfillPaths(args.systemCodexHomePath)
  const legacyCodexHomePath = dirname(paths.managedSessionsRoot)
  const targetPath = join(args.targetHome, rolloutPath)
  const relativePath = codexDatedRolloutRelativePath(join(args.sourceHome, 'sessions'), sourcePath)
  // An account already holding this rollout is compared with the copy as it is, so the swap waits.
  if (
    relativePath &&
    sameRuntimePath(args.sourceHome, legacyCodexHomePath) &&
    !(await lstat(targetPath).then(
      () => true,
      (error: unknown) => !isDefinitiveAbsence(error)
    ))
  ) {
    if (args.checkNamed) {
      await args.checkNamed()
    }
    await swapLegacySessionCopyBeforeCodex({ managedHome: legacyCodexHomePath, relativePath })
  }
  await materializeLegacyRollout(
    args.transcriptPath,
    targetPath,
    paths.auditLogPath,
    args.checkNamed,
    args.hardlinkOnly
  )
  return args.targetHome
}

/**
 * Vault dedup may choose any account's bridge alias; prefer selected credentials when it holds the same rollout.
 * Return null for unbridged/unsupported layouts; transient read failures must not switch credentials.
 */
async function resolveSelectedAccountCodexHomeForResume(
  args: AiVaultPrepareSessionResumeArgs,
  options: Parameters<typeof prepareLegacySharedCodexSessionResume>[1]
): Promise<AiVaultPrepareSessionResumeResult | null> {
  // Only Vault supplies a selector. Terminal restarts have their own credential and writer checks.
  if (!options.getSelectedHostAccountCodexHomePath || isWslUncPath(args.filePath)) {
    return null
  }
  // Not options.systemCodexHomePath: a history-source folder carries no login.
  const systemHome = getSystemCodexHomePath()
  const sourceHome = args.codexHome ?? systemHome
  if (isWslUncPath(sourceHome)) {
    return null
  }
  const rolloutPath = codexHomeRolloutRelativePath(sourceHome, resolve(args.filePath))
  if (!rolloutPath) {
    return null
  }
  const selected = await options.getSelectedHostAccountCodexHomePath()
  if (!selected && (!args.codexHome || !options.isHostSystemDefaultRealHomeSelected())) {
    return null
  }
  const targetHome = selected ?? systemHome
  if (isWslUncPath(targetHome) || sameRuntimePath(targetHome, sourceHome)) {
    return null
  }
  try {
    if (!(await isSameRollout(args.filePath, join(targetHome, rolloutPath)))) {
      return null
    }
    return selected
      ? { useRealCodexHome: false, substituteCodexHome: selected }
      : { useRealCodexHome: true }
  } catch (error) {
    // The async bridge may not have populated this account yet.
    if (isDefinitiveAbsence(error)) {
      return null
    }
    // STA-4607: only definitive absence permits fallback; transient errors must not switch accounts.
    throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: error })
  }
}

async function materializeLegacyRollout(
  sourcePath: string,
  targetPath: string,
  auditLogPath: string,
  checkNamed?: () => Promise<void>,
  hardlinkOnly = false
): Promise<void> {
  const sourceStat = await lstat(sourcePath)
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error('Legacy rollout source is not a regular file.')
  }
  // A cleanup deleting every name of this rollout would miss one installed meanwhile.
  const outcome = await linkCodexRolloutUnlessHeld(sourcePath, () =>
    installRollout(sourcePath, targetPath, checkNamed, hardlinkOnly)
  )
  if (outcome === 'held') {
    throw new Error('This rollout is being deleted with its workspace.')
  }
  if (outcome === 'skipped') {
    return
  }

  const summary = {
    stopped: false,
    scannedFiles: 1,
    linkedFiles: 0,
    copiedFiles: 0,
    skippedExistingFiles: 0,
    skippedUnexpectedFiles: 0,
    skippedSymlinkFiles: 0,
    skippedUnsupportedFilesystemFiles: 0,
    failedDirectories: 0,
    failedFiles: 0,
    failedHealAuditRecords: 0
  }
  await appendCodexSessionHealAuditRecord(
    createCodexSessionBackfillAuditWriter(auditLogPath),
    summary,
    { action: 'targeted-resume', source: sourcePath, target: targetPath }
  )
}

async function installRollout(
  sourcePath: string,
  targetPath: string,
  checkNamed: (() => Promise<void>) | undefined,
  hardlinkOnly: boolean
): Promise<'installed' | 'skipped'> {
  await mkdir(dirname(targetPath), { recursive: true })
  if (checkNamed) {
    await checkNamed()
  }
  try {
    await link(sourcePath, targetPath)
  } catch (linkError) {
    if (errnoCodeOrUnknown(linkError) === 'EEXIST') {
      await assertMatchingExistingTarget(sourcePath, targetPath)
    } else if (hardlinkOnly) {
      return 'skipped'
    } else {
      try {
        const outcome = await copyCodexRolloutWithoutOverwrite(sourcePath, targetPath, checkNamed)
        if (outcome === 'existing') {
          await assertMatchingExistingTarget(sourcePath, targetPath)
        }
      } catch (copyError) {
        if (copyError instanceof AtomicNoReplaceUnsupportedError) {
          throw new Error('The target filesystem cannot safely install this rollout.', {
            cause: copyError
          })
        }
        throw copyError
      }
    }
  }
  return 'installed'
}

async function assertMatchingExistingTarget(sourcePath: string, targetPath: string): Promise<void> {
  if (!(await isSameRollout(sourcePath, targetPath))) {
    throw new Error('A different rollout already occupies the real-home target path.')
  }
}

async function isSameRollout(sourcePath: string, targetPath: string): Promise<boolean> {
  const [source, target] = await Promise.all([
    lstat(sourcePath, { bigint: true }),
    lstat(targetPath, { bigint: true })
  ])
  return (
    source.isFile() &&
    target.isFile() &&
    (sameFile(source, target) ||
      (source.size === target.size &&
        (await fileDigest(sourcePath)) === (await fileDigest(targetPath))))
  )
}

async function fileDigest(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function sameRuntimePath(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}
