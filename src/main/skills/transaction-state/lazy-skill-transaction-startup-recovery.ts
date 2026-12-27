import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { SkillTransactionStartupRecoveryReport } from './skill-transaction-startup-recovery'

const EMPTY_RECOVERY_REPORT: SkillTransactionStartupRecoveryReport = {
  scanned: 0,
  recovered: 0,
  deferred: 0,
  orphanedExtractionsRecovered: 0,
  orphanedLocksReclaimed: 0,
  failures: [],
  truncated: false
}

export async function recoverPendingSkillTransactionsLazy(
  stateDirectory: string
): Promise<SkillTransactionStartupRecoveryReport> {
  const entries = await readdir(stateDirectory).catch((error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'ENOENT' ? null : ['fallback']
  )
  if (!entries || entries.length === 0) {
    return { ...EMPTY_RECOVERY_REPORT, failures: [] }
  }
  const { recoverPendingSkillTransactions } = await import('./skill-transaction-startup-recovery')
  return recoverPendingSkillTransactions(stateDirectory)
}

/** Whichever process owns the core replays skill journals an earlier run left unfinished. */
export function startSkillTransactionRecovery(
  userDataPath: string
): Promise<SkillTransactionStartupRecoveryReport> {
  const recovery = recoverPendingSkillTransactionsLazy(join(userDataPath, 'skill-installs'))
  void recovery
    .then(({ scanned, recovered, failures, truncated }) => {
      if (scanned || failures.length || truncated) {
        console.info('[skills] startup transaction recovery:', {
          scanned,
          recovered,
          failures: failures.map((failure) => failure.code),
          truncated
        })
      }
    })
    .catch((error) => console.warn('[skills] startup transaction recovery failed:', error))
  return recovery
}
