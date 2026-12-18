/** Capture runs only after the incumbent's confirmed exit: a live SQLite WAL is not a backup boundary. */
import { execOrcadStateMutationOr } from '../host-state/orcad-state-mutation-exec'
import { orcadSnapshotsRoot } from '../host-state/orcad-snapshot-room'
import {
  captureOrcadStateSnapshotCommand,
  parseOrcadSnapshotCapture
} from '../host-state/orcad-state-snapshot'
import { orcadSnapshotFailureReason } from '../host-state/orcad-state-snapshot-space'
import { orcadRemoteBaseDir } from '../install/orcad-remote-windows-node'
import type { OrcadActivationRecord, OrcadStateSnapshot } from './orcad-activation-record'
import type { OrcadActivateTransaction } from './orcad-activation-transaction'
import { orcadSnapshotPath } from './orcad-incumbent-recovery'
import type { OrcadSlotOptions } from './orcad-recovery-slot'

export type OrcadActivationSnapshotCapture =
  | { state: 'captured' | 'empty'; snapshot: OrcadStateSnapshot | null }
  | { state: 'failed'; reason: string | null }

export async function captureOrcadActivationSnapshot(
  options: OrcadSlotOptions,
  transaction: Pick<OrcadActivateTransaction, 'snapshot' | 'candidateVersion' | 'startedAt'>,
  recordBefore: OrcadActivationRecord
): Promise<OrcadActivationSnapshotCapture> {
  const { dirName } = transaction.snapshot
  const output = await execOrcadStateMutationOr(
    options,
    captureOrcadStateSnapshotCommand(
      options.host,
      options.userDataDir,
      orcadSnapshotPath(options, dirName),
      orcadRemoteBaseDir(options.host, options.remoteHome),
      {
        snapshotsRoot: orcadSnapshotsRoot(options),
        keep: [dirName, ...(recordBefore.snapshot ? [recordBefore.snapshot.dirName] : [])]
      }
    ),
    'FAILED'
  )
  const state = parseOrcadSnapshotCapture(output)
  if (state === 'failed') {
    return { state, reason: orcadSnapshotFailureReason(output) }
  }
  return {
    state,
    snapshot:
      state === 'captured'
        ? {
            dirName,
            takenBeforeVersion: transaction.candidateVersion,
            readableByVersion: recordBefore.active,
            takenAt: transaction.startedAt
          }
        : null
  }
}
