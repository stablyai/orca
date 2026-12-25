import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import {
  type AiVaultPrepareSessionResumeArgs,
  type AiVaultPrepareSessionResumeResult,
  isPerAccountManagedCodexHome
} from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  appendCodexSessionHealAuditRecord,
  createCodexSessionBackfillAuditWriter
} from '../rollouts/codex-session-ledger-stream'
import {
  AtomicNoReplaceUnsupportedError,
  copyCodexRolloutWithoutOverwrite
} from '../rollouts/codex-rollout-copy'
import { resolveCodexSessionBackfillPaths } from '../backfill/codex-session-backfill-paths'
import { codexDatedRolloutRelativePath } from './codex-session-resume-home'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import {
  settleLegacySessionCopyName,
  swapLegacySessionCopy,
  type LegacySessionCopySwap
} from '../bridges/codex-legacy-session-copy'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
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
    getSelectedHostAccountCodexHomePath?: () => string | null
    legacyCodexHomePath?: string
    systemCodexHomePath?: string
    /** An account restart follows, which swaps only when the account doesn't hold the rollout. */
    leaveSwapToAccountRestart?: boolean
  }
): Promise<AiVaultPrepareSessionResumeResult> {
  const substituteCodexHome = await resolveSelectedAccountCodexHomeForResume(args, options)
  if (substituteCodexHome) {
    return { useRealCodexHome: false, substituteCodexHome }
  }
  const paths = resolveCodexSessionBackfillPaths(options.systemCodexHomePath)
  const legacyCodexHomePath = options.legacyCodexHomePath ?? dirname(paths.managedSessionsRoot)
  const managedSessionsRoot = join(legacyCodexHomePath, 'sessions')
  if (
    args.agent !== 'codex' ||
    args.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    !args.codexHome ||
    !sameRuntimePath(args.codexHome, legacyCodexHomePath)
  ) {
    return { useRealCodexHome: false }
  }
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
  if (!relativePath) {
    throw new Error(RETRYABLE_RESUME_ERROR)
  }
  const targetPath = join(paths.systemSessionsRoot, relativePath)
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
}): Promise<LegacySessionCopySwap> {
  try {
    return await swapLegacySessionCopy(args)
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
  /** Refuse the move when the copy refresh could not run under another writer hold. */
  requireFreshLegacyCopy?: boolean
}): Promise<string> {
  if (sameRuntimePath(args.sourceHome, args.targetHome)) {
    return args.targetHome
  }
  const relativePath = codexDatedRolloutRelativePath(
    join(args.sourceHome, 'sessions'),
    resolve(args.transcriptPath)
  )
  if (!relativePath) {
    throw new Error(RETRYABLE_RESUME_ERROR)
  }
  const paths = resolveCodexSessionBackfillPaths(args.systemCodexHomePath)
  const legacyCodexHomePath = dirname(paths.managedSessionsRoot)
  const targetPath = join(args.targetHome, 'sessions', relativePath)
  // An account already holding this rollout is compared with the copy as it is, so the swap waits.
  if (
    sameRuntimePath(args.sourceHome, legacyCodexHomePath) &&
    !(await lstat(targetPath).then(
      () => true,
      (error: unknown) => !isDefinitiveAbsence(error)
    ))
  ) {
    if (args.checkNamed) {
      await args.checkNamed()
    }
    const swapped = await swapLegacySessionCopyBeforeCodex({
      managedHome: legacyCodexHomePath,
      relativePath
    })
    if (swapped === 'deferred' && args.requireFreshLegacyCopy) {
      // Publishing the unrefreshed copy would mark it as independent history once the replacement writes.
      throw new Error(RETRYABLE_RESUME_ERROR)
    }
  }
  await materializeLegacyRollout(
    args.transcriptPath,
    targetPath,
    paths.auditLogPath,
    args.checkNamed
  )
  return args.targetHome
}

/**
 * Vault dedup may choose any account's bridge alias; prefer selected credentials when its rollout exists.
 * Return null for unbridged/unsupported layouts; transient read failures must not switch credentials.
 */
async function resolveSelectedAccountCodexHomeForResume(
  args: AiVaultPrepareSessionResumeArgs,
  options: { getSelectedHostAccountCodexHomePath?: () => string | null }
): Promise<string | null> {
  if (
    args.agent !== 'codex' ||
    args.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    !args.codexHome ||
    parseWslUncPath(args.codexHome) !== null ||
    !isPerAccountManagedCodexHome(args.codexHome)
  ) {
    return null
  }
  const selectedCodexHome = options.getSelectedHostAccountCodexHomePath?.() ?? null
  if (!selectedCodexHome || sameRuntimePath(selectedCodexHome, args.codexHome)) {
    return null
  }
  const relativePath = codexDatedRolloutRelativePath(
    join(args.codexHome, 'sessions'),
    resolve(args.filePath)
  )
  if (!relativePath) {
    return null
  }
  const candidatePath = join(selectedCodexHome, 'sessions', relativePath)
  try {
    const candidateStat = await lstat(candidatePath)
    // The async bridge may not have populated this account yet.
    return candidateStat.isFile() && !candidateStat.isSymbolicLink() ? selectedCodexHome : null
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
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
  checkNamed?: () => Promise<void>
): Promise<void> {
  const sourceStat = await lstat(sourcePath)
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error('Legacy rollout source is not a regular file.')
  }
  // A cleanup deleting every name of this rollout would miss one installed meanwhile.
  if (
    (await linkCodexRolloutUnlessHeld(sourcePath, () =>
      installRollout(sourcePath, targetPath, checkNamed)
    )) === 'held'
  ) {
    throw new Error('This rollout is being deleted with its workspace.')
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
  checkNamed?: () => Promise<void>
): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  if (checkNamed) {
    await checkNamed()
  }
  try {
    await link(sourcePath, targetPath)
  } catch (linkError) {
    if (isExistsError(linkError)) {
      await assertMatchingExistingTarget(sourcePath, targetPath)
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
}

async function assertMatchingExistingTarget(sourcePath: string, targetPath: string): Promise<void> {
  const [sourceStat, targetStat] = await Promise.all([lstat(sourcePath), lstat(targetPath)])
  if (
    !targetStat.isFile() ||
    targetStat.isSymbolicLink() ||
    sourceStat.size !== targetStat.size ||
    ((sourceStat.dev !== targetStat.dev || sourceStat.ino !== targetStat.ino) &&
      (await fileDigest(sourcePath)) !== (await fileDigest(targetPath)))
  ) {
    throw new Error('A different rollout already occupies the real-home target path.')
  }
}

async function fileDigest(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

function sameRuntimePath(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}

function isExistsError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST'
}
