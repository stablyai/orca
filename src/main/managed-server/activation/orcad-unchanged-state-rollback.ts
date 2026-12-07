/** Unchanged state makes restoring the snapshot a no-op, so rollback is one atomic record write. Any doubt keeps record and snapshot. */
import { execOrcadRemote } from '../install/orcad-remote-runtime-control'
import { orcadRemoteBaseDir } from '../install/orcad-remote-windows-node'
import {
  compareOrcadStateSnapshotCommand,
  orcadSnapshotIsUnchanged
} from '../host-state/orcad-state-snapshot'
import { ORCAD_RECOVERY_CHANGED_STATE_CODE } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { errorMessage } from '../../../shared/errors/error-message'
import { withOrcadActivationLock } from './orcad-activation-lock'
import { withRolledBackVersion, type OrcadActivationRecord } from './orcad-activation-record'
import {
  readOrcadActivationRecordStrict,
  writeOrcadActivationRecord
} from './orcad-activation-record-store'
import { readOrcadActivationTransaction } from './orcad-activation-transaction-store'
import {
  initialOrcadActivationAdmissionCommand,
  parseInitialOrcadActivationAdmission
} from './orcad-initial-activation-admission'
import { orcadSnapshotPath } from './orcad-incumbent-recovery'
import type { OrcadSlotOptions } from './orcad-recovery-slot'

export type OrcadUnchangedStateRollback =
  | { outcome: 'rolled-back'; record: OrcadActivationRecord }
  /** `retry` marks a refusal another run or a later boot may clear by itself. */
  | { outcome: 'refused'; code: string; retry: boolean; reason: string }

export async function rollBackUnchangedOrcadActivation(
  options: OrcadSlotOptions,
  input: {
    /** The unusable active slot; a record that moved on is not this caller's to roll back. */
    activeVersion: string
    /** Proves the exact predecessor and names a slot dir whose runtime can run the owner probe. */
    provePredecessor: (
      record: OrcadActivationRecord
    ) => Promise<{ runtimeDir: string } | { refusal: string }>
    now?: () => Date
  }
): Promise<OrcadUnchangedStateRollback> {
  const refuse = (code: string, reason: string, retry = false): OrcadUnchangedStateRollback => ({
    outcome: 'refused',
    code,
    retry,
    reason
  })
  try {
    return await withOrcadActivationLock<OrcadUnchangedStateRollback>(
      options,
      async () => {
        if (await readOrcadActivationTransaction(options)) {
          return refuse(
            'orcad_boot_rollback_transaction_pending',
            'An interrupted activation must be reconciled first.',
            true
          )
        }
        const record = await readOrcadActivationRecordStrict(options)
        if (record.active !== input.activeVersion) {
          return refuse(
            'orcad_boot_rollback_record_changed',
            'Another run changed the activation record.',
            true
          )
        }
        if (!record.snapshot) {
          return refuse(
            'orcad_boot_rollback_snapshot_missing',
            'The activation record names no pre-activation snapshot.'
          )
        }
        const predecessor = await input.provePredecessor(record)
        if ('refusal' in predecessor) {
          return refuse('orcad_boot_rollback_no_safe_predecessor', predecessor.refusal)
        }
        const owner = parseInitialOrcadActivationAdmission(
          await execOrcadRemote(
            options,
            initialOrcadActivationAdmissionCommand(
              options.host,
              options.userDataDir,
              predecessor.runtimeDir,
              options.nodePath
            )
          )
        )
        if (owner.decision !== 'proceed') {
          return refuse(owner.code, owner.reason, true)
        }
        const snapshotDir = orcadSnapshotPath(options, record.snapshot.dirName)
        const comparison = await execOrcadRemote(
          options,
          compareOrcadStateSnapshotCommand(
            options.host,
            options.userDataDir,
            snapshotDir,
            orcadRemoteBaseDir(options.host, options.remoteHome)
          )
        ).catch(() => '')
        if (!orcadSnapshotIsUnchanged(comparison)) {
          return refuse(
            ORCAD_RECOVERY_CHANGED_STATE_CODE,
            `Profile state changed since the snapshot at ${snapshotDir} (or the comparison ` +
              'could not be made), so the previous build was not started against it. The ' +
              'snapshot is retained.'
          )
        }
        const rolledBack = withRolledBackVersion(record, (input.now ?? (() => new Date()))())
        await writeOrcadActivationRecord(options, rolledBack)
        return { outcome: 'rolled-back', record: rolledBack }
      },
      () =>
        refuse('orcad_boot_rollback_fence_held', 'Another run holds the activation fence.', true)
    )
  } catch (error) {
    return refuse(
      'orcad_boot_rollback_unverifiable',
      `The rollback preconditions could not be verified: ${errorMessage(error)}`
    )
  }
}
