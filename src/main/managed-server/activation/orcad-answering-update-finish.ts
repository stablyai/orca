/** Finishes an update whose app went away once the new server was up: it records what already runs, and never stops or starts a server. */
import { RemoteInstallLockBusyError } from '../install/install-lock/remote-install-lock'
import { orcadLivenessProvenExited } from '../install/launch/orcad-remote-launch'
import {
  planOrcadTransactionRecovery,
  type OrcadActivationTransaction
} from './orcad-activation-transaction'
import { withStaleOrcadActivationRecoveryLock } from './orcad-activation-lock'
import {
  readOrcadActivationRecord,
  writeOrcadActivationRecord
} from './orcad-activation-record-store'
import { readOrcadActivationTransaction } from './orcad-activation-transaction-store'
import { OrcadActiveReadinessError, probeActiveOrcadReadiness } from './orcad-active-readiness'
import { commitReadyOrcadCandidate } from './orcad-interrupted-candidate-resume'
import {
  orcadSlotDir,
  resolveOrcadSlotIdentity,
  slotLiveness,
  type OrcadSlotOptions
} from './orcad-recovery-slot'

/** False when nothing was finished: no update is unfinished, a live run holds the host, or finishing would take more than a record. */
export async function finishAnsweringOrcadUpdate(options: OrcadSlotOptions): Promise<boolean> {
  const unfinished = await readOrcadActivationTransaction(options)
  if (!unfinished || !(await planFinish(options, unfinished))) {
    return false
  }
  try {
    return await withStaleOrcadActivationRecoveryLock(options, async (lock) => {
      // Asked again under the lock: another desktop may have settled it, or the server may have stopped.
      const transaction = await readOrcadActivationTransaction(options)
      const finish = transaction && (await planFinish(options, transaction))
      if (!finish) {
        if (transaction) {
          lock.retain()
        }
        return false
      }
      await finish()
      return true
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      return false
    }
    throw error
  }
}

/** The record write that settles this update, or null unless the server it should leave running is up and ready. */
async function planFinish(
  options: OrcadSlotOptions,
  transaction: OrcadActivationTransaction
): Promise<(() => Promise<void>) | null> {
  // A foreground supervisor settles its own candidate.
  if (transaction.operation !== 'activate' || transaction.candidateProcess) {
    return null
  }
  const plan = planOrcadTransactionRecovery(transaction, await readOrcadActivationRecord(options))
  switch (plan.action) {
    case 'finish-commit':
      return (await isReady(options, plan.record.active))
        ? () => writeOrcadActivationRecord(options, plan.record)
        : null
    case 'stabilize-committed':
      return (await isReady(options, plan.activeVersion)) ? async () => {} : null
    case 'undo': {
      if (transaction.stopRequest) {
        return null
      }
      if (!plan.launchedVersion) {
        return (await isReady(options, plan.activeVersion)) ? async () => {} : null
      }
      const { state } = transaction.snapshot
      // Without the app version a commit would lose the protection against downgrades.
      if (state === 'pending' || transaction.candidateAppVersion === undefined) {
        return null
      }
      const old = plan.activeVersion
      return (!old ||
        orcadLivenessProvenExited(await slotLiveness(options, orcadSlotDir(options, old)))) &&
        (await isReady(options, plan.launchedVersion))
        ? () => commitReadyOrcadCandidate(options, transaction, state)
        : null
    }
    case 'keep-serving':
    case 'refuse':
    case 'resume-stop':
    case 'confirm-decommissioned':
      return null
  }
}

async function isReady(options: OrcadSlotOptions, version: string | null): Promise<boolean> {
  if (!version) {
    return false
  }
  const { remoteDir, buildHash } = await resolveOrcadSlotIdentity(options, version)
  try {
    await probeActiveOrcadReadiness(
      { ...options, remoteInstallDir: remoteDir },
      { buildHash, fullVersion: version }
    )
    return true
  } catch (error) {
    if (error instanceof OrcadActiveReadinessError) {
      return false
    }
    throw error
  }
}
