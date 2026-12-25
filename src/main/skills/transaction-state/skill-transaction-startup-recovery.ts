import {
  deferUntilWslDistroRunning,
  isWslDistroRunningForBackgroundWork
} from '../../wsl/discovery/wsl-background-distro-gate'
import { wslStopWindowKey } from '../../wsl/discovery/wsl-distro-stop-window'
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import {
  acquireSkillInstallLock,
  reclaimDeadSkillInstallLocks,
  skillInstallLockPath
} from './skill-install-lock'
import { recoverPendingSkillExtractions } from './skill-extraction-recovery'
import { skillInstallStateKey } from './skill-install-provenance'
import {
  readSkillInstallRecoveryJournal,
  recoverSkillInstallTransaction
} from '../install/skill-install-recovery'
import {
  readSkillRemovalRecoveryJournal,
  recoverSkillRemovalTransaction
} from '../managed-remove/skill-remove-recovery'
import { startSkillPhaseOperation } from '../observability/skill-operation-observability'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import { readSkillPlacementRecoveryJournal } from '../provider-placement/skill-placement-recovery-journal'
import {
  readSkillDeleteRecoveryJournal,
  recoverSkillDeleteTransaction
} from '../skill-delete/skill-delete-recovery'
import { recoverSkillPlacementTransaction } from '../provider-placement/skill-placement-transaction'
import {
  DeferredSkillJournals,
  mergeJournalCandidates,
  pendingTransactions,
  type SkillRecoveryScope
} from './skill-pending-transactions'

const MAX_PENDING_TRANSACTION_JOURNALS = 64
const MAX_TRANSACTION_JOURNAL_BYTES = 4 * 1024 * 1024

export type SkillTransactionStartupRecoveryReport = {
  scanned: number
  recovered: number
  /** Journals kept for a stopped WSL distro (E9); recovery runs again once it runs. */
  deferred: number
  orphanedExtractionsRecovered: number
  orphanedLocksReclaimed: number
  failures: { journalKey: string; code: string }[]
  truncated: boolean
}

function failureCode(error: unknown): string {
  return error instanceof Error && /^skill-[a-z0-9-]+$/.test(error.message)
    ? error.message
    : 'skill-transaction-startup-recovery-failed'
}

async function scanJournalDirectory(
  stateDirectory: string,
  directoryName: 'journals' | 'removal-journals' | 'placement-journals' | 'delete-journals'
): Promise<{
  candidates: { canonicalPath: string; journalKey: string }[]
  failures: { journalKey: string; code: string }[]
  truncated: boolean
}> {
  const entries = await readdir(join(stateDirectory, directoryName), { withFileTypes: true }).catch(
    (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return []
      }
      throw error
    }
  )
  const journalEntries = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .sort((left, right) => left.name.localeCompare(right.name))
  const candidates: { canonicalPath: string; journalKey: string }[] = []
  const failures: { journalKey: string; code: string }[] = []
  for (const entry of journalEntries.slice(0, MAX_PENDING_TRANSACTION_JOURNALS)) {
    const journalKey = entry.name.slice(0, -'.json'.length)
    try {
      const parsed: unknown = JSON.parse(
        (
          await readNodeFileWithinLimit(
            join(stateDirectory, directoryName, entry.name),
            MAX_TRANSACTION_JOURNAL_BYTES
          )
        ).buffer.toString('utf8')
      )
      const canonicalPath =
        parsed && typeof parsed === 'object' && 'canonicalPath' in parsed
          ? (parsed as { canonicalPath?: unknown }).canonicalPath
          : null
      if (
        typeof canonicalPath !== 'string' ||
        canonicalPath.length > 32_768 ||
        skillInstallStateKey(canonicalPath) !== journalKey
      ) {
        throw new Error('skill-transaction-journal-invalid')
      }
      candidates.push({ canonicalPath, journalKey })
    } catch (error) {
      failures.push({ journalKey, code: failureCode(error) })
    }
  }
  return {
    candidates,
    failures,
    truncated: journalEntries.length > MAX_PENDING_TRANSACTION_JOURNALS
  }
}

async function recoverPendingSkillTransactionsUnobserved(
  stateDirectory: string,
  scope: SkillRecoveryScope | undefined
): Promise<SkillTransactionStartupRecoveryReport> {
  const [installs, removals, placements, deletes, extractions, locks] = await Promise.all([
    scanJournalDirectory(stateDirectory, 'journals'),
    scanJournalDirectory(stateDirectory, 'removal-journals'),
    scanJournalDirectory(stateDirectory, 'placement-journals'),
    scanJournalDirectory(stateDirectory, 'delete-journals'),
    recoverPendingSkillExtractions(stateDirectory, scope?.extractionKeys),
    // A deferred replay runs mid-session: it touches only its own journals.
    scope
      ? { scanned: 0, reclaimed: 0, truncated: false }
      : reclaimDeadSkillInstallLocks(stateDirectory)
  ])
  const report: SkillTransactionStartupRecoveryReport = {
    scanned:
      installs.candidates.length +
      removals.candidates.length +
      placements.candidates.length +
      deletes.candidates.length +
      extractions.scanned,
    recovered: extractions.recovered,
    deferred: extractions.deferred.length,
    orphanedExtractionsRecovered: extractions.recovered,
    orphanedLocksReclaimed: locks.reclaimed,
    failures: [
      ...installs.failures,
      ...removals.failures,
      ...placements.failures,
      ...deletes.failures,
      ...extractions.failures
    ],
    truncated:
      installs.truncated ||
      removals.truncated ||
      placements.truncated ||
      deletes.truncated ||
      extractions.truncated ||
      locks.truncated
  }
  const pending = pendingTransactions(installs.candidates, removals.candidates)
  mergeJournalCandidates(pending, placements.candidates, 'placement')
  mergeJournalCandidates(pending, deletes.candidates, 'delete')
  const deferred = new DeferredSkillJournals()
  for (const { distro, journalKey } of extractions.deferred) {
    deferred.add(distro, 'extractionKeys', journalKey)
  }
  for (const pendingTransaction of pending) {
    if (scope && !scope.canonicalPaths.has(pendingTransaction.canonicalPath)) {
      continue
    }
    let releaseLock: (() => Promise<void>) | null = null
    try {
      releaseLock = await acquireSkillInstallLock({
        path: skillInstallLockPath(stateDirectory, pendingTransaction.canonicalPath)
      })
      const installJournal = pendingTransaction.install
        ? await readSkillInstallRecoveryJournal(stateDirectory, pendingTransaction.canonicalPath)
        : null
      const removalJournal = pendingTransaction.removal
        ? await readSkillRemovalRecoveryJournal(stateDirectory, pendingTransaction.canonicalPath)
        : null
      const placementJournal = pendingTransaction.placement
        ? await readSkillPlacementRecoveryJournal(stateDirectory, pendingTransaction.canonicalPath)
        : null
      const deleteJournal = pendingTransaction.delete
        ? await readSkillDeleteRecoveryJournal(stateDirectory, pendingTransaction.canonicalPath)
        : null
      const distros = new Map(
        [
          installJournal?.receipt.wslDistro,
          removalJournal?.receipt.wslDistro,
          placementJournal?.wslDistro,
          deleteJournal?.wslDistro
        ]
          .filter((distro): distro is string => Boolean(distro))
          .map((distro): [string, string] => [wslStopWindowKey(distro), distro])
      )
      if (distros.size > 1 || (distros.size && process.platform !== 'win32')) {
        throw new Error('skill-transaction-wsl-recovery-unavailable')
      }
      const [distro] = distros.values()
      // Startup is no user act (E9): a stopped distro keeps its journal until it runs.
      if (distro && !(await isWslDistroRunningForBackgroundWork(distro))) {
        deferred.add(distro, 'canonicalPaths', pendingTransaction.canonicalPath)
        report.deferred += 1
        continue
      }
      const filesystem = distro
        ? new WslSkillInstallFilesystem(distro, [
            dirname(pendingTransaction.canonicalPath),
            ...(removalJournal?.allowedProviderRoots ?? []),
            ...(placementJournal?.actions.map((action) => action.rootPath) ?? [])
          ])
        : undefined
      // Authorize replay from journal roots before touching disk; they are its sole containment evidence.
      if (deleteJournal) {
        filesystem?.authorizeRoots(deleteJournal.allowedRoots)
      }
      if (removalJournal) {
        await recoverSkillRemovalTransaction(
          stateDirectory,
          pendingTransaction.canonicalPath,
          filesystem
        )
        report.recovered += 1
      }
      if (installJournal) {
        await recoverSkillInstallTransaction(
          stateDirectory,
          pendingTransaction.canonicalPath,
          filesystem
        )
        report.recovered += 1
      }
      // Placement needs the delete's outcome: a restored skill to place, or nothing left to do.
      if (deleteJournal) {
        await recoverSkillDeleteTransaction(
          stateDirectory,
          pendingTransaction.canonicalPath,
          filesystem
        )
        report.recovered += 1
      }
      if (placementJournal) {
        await recoverSkillPlacementTransaction(
          stateDirectory,
          pendingTransaction.canonicalPath,
          filesystem
        )
        report.recovered += 1
      }
    } catch (error) {
      report.failures.push({
        journalKey: pendingTransaction.journalKey,
        code: failureCode(error)
      })
    } finally {
      await releaseLock?.().catch((error) => {
        report.failures.push({
          journalKey: pendingTransaction.journalKey,
          code: failureCode(error)
        })
      })
    }
  }
  for (const [distro, held] of deferred.entries()) {
    deferUntilWslDistroRunning(distro, `skill-recovery:${stateDirectory}`, () =>
      recoverPendingSkillTransactions(stateDirectory, held)
    )
  }
  return report
}

/** `scope`: a deferred replay's held-back journals; without it, startup's full recovery. */
export async function recoverPendingSkillTransactions(
  stateDirectory: string,
  scope?: SkillRecoveryScope
): Promise<SkillTransactionStartupRecoveryReport> {
  const operation = startSkillPhaseOperation({ phase: 'recovery', destination: 'startup' })
  try {
    const report = await recoverPendingSkillTransactionsUnobserved(stateDirectory, scope)
    operation.complete({
      status:
        report.failures.length || report.truncated || report.deferred ? 'partial' : 'complete',
      scannedCount: report.scanned,
      recoveredCount: report.recovered,
      failureCount: report.failures.length,
      orphanCount: report.orphanedExtractionsRecovered + report.orphanedLocksReclaimed,
      truncated: report.truncated
    })
    return report
  } catch (error) {
    operation.fail(error)
    throw error
  }
}
