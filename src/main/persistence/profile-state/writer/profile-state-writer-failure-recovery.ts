import type { ProfileStateWriterInitialization } from './profile-state-writer-protocol'
import {
  ProfileStateWriterError,
  profileStateWriterFailureOutcome
} from './profile-state-writer-errors'
import {
  ProfileStateWriteWorkerClient,
  type AutomationRunSnapshotSeed
} from './profile-state-writer-worker-client'
import type { ProfileStateWorkerAuthorityOptions } from '../profile-state-worker-authority'
import type { ProfileStateBackupRotation } from '../backup/profile-state-backup-rotation'

export function abortedProfileStateWriterError(): ProfileStateWriterError {
  return new ProfileStateWriterError(
    'profile-state-writer-aborted',
    'Profile state writer was aborted',
    'known-failure'
  )
}

export async function finishCloseProfileStateAuthority(
  backups: ProfileStateBackupRotation,
  stopping: Promise<void> | undefined,
  getWriter: () => ProfileStateWriteWorkerClient | null,
  refreshLegacyDocuments: boolean
): Promise<void> {
  backups.stop()
  // A stop already under way owns the writer; let it finish before deciding what is left to close.
  const writerClosed = stopping
    ? stopping.then(() => getWriter()?.close({ refreshLegacyDocuments }))
    : getWriter()?.close({ refreshLegacyDocuments })
  const settled = await Promise.allSettled([backups.drain(), writerClosed])
  for (const result of settled) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
}

export function createProfileStateWriter(
  initialization: ProfileStateWriterInitialization,
  options: ProfileStateWorkerAuthorityOptions,
  reportInitializationFailure: boolean,
  onIndeterminateFailure: (writer: ProfileStateWriteWorkerClient, error: Error) => void,
  runSnapshotSeed?: AutomationRunSnapshotSeed
): ProfileStateWriteWorkerClient {
  let writer: ProfileStateWriteWorkerClient
  writer = new ProfileStateWriteWorkerClient(initialization, {
    ...options,
    reportInitializationFailure,
    onFailure: (error) => {
      if (profileStateWriterFailureOutcome(error) === 'indeterminate') {
        onIndeterminateFailure(writer, error)
      } else {
        options.onFailure?.(error)
      }
    }
  })
  if (runSnapshotSeed) {
    writer.seedAutomationRunSnapshot(runSnapshotSeed.persisted, runSnapshotSeed.runs)
  }
  return writer
}

/** Retires the faulted writer for a reopen, or reports saving stopped when recovery is not possible. */
export function closeIndeterminateProfileStateWriter(
  writer: ProfileStateWriteWorkerClient,
  canClose: () => boolean,
  retire: (revision: number) => boolean,
  reportStopped: () => void
): Promise<void> | undefined {
  if (!canClose()) {
    reportStopped()
    return undefined
  }
  const revision = writer.lastAcknowledgedRevision
  return writer
    .close()
    .catch(() => {})
    .then(() => {
      if (!retire(revision)) {
        reportStopped()
      }
    })
}
