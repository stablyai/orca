import type { ProfileStateMaintenance } from '../../loading-store/profile-writing/profile-state-authority'
import type { ProfileStateWriterInitialization } from './profile-state-writer-protocol'
import {
  closedProfileStateWriterError,
  isMissingWorkerBundleError,
  profileStateWriterFailureOutcome
} from './profile-state-writer-errors'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import type { ProfileStateWorkerAuthorityOptions } from '../profile-state-worker-authority'
import {
  reportTerminalReopenFailure,
  type ProfileStateWriterReopenPolicy
} from './profile-state-writer-reopen-policy'

export function createProfileStateWriter(
  initialization: ProfileStateWriterInitialization,
  options: ProfileStateWorkerAuthorityOptions,
  reportInitializationFailure: boolean,
  onIndeterminateFailure: (writer: ProfileStateWriteWorkerClient, error: Error) => void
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

export async function finishWorkerAuthorityClose(
  stopAndDrainBackups: () => Promise<void>,
  closeWriter: () => Promise<void> | undefined
): Promise<void> {
  const settled = await Promise.allSettled([stopAndDrainBackups(), closeWriter()])
  for (const result of settled) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
}

export function createWorkerMaintenanceHandle(args: {
  expectedWriter: ProfileStateWriteWorkerClient | null
  getWriter: () => ProfileStateWriteWorkerClient | null
  getStoppedFailure: () => Error | undefined
  resumeWriter: () => Promise<void>
  closeOnFailure: () => Promise<void>
}): ProfileStateMaintenance {
  let consumed = false
  return {
    resume: async () => {
      if (consumed || args.getWriter() !== args.expectedWriter) {
        throw new Error('Profile maintenance resume has already been consumed')
      }
      const failure = args.getStoppedFailure()
      if (failure) {
        throw failure
      }
      consumed = true
      try {
        await args.resumeWriter()
      } catch (error) {
        await args.closeOnFailure()
        throw error
      }
    }
  }
}

export function forgetFailedProfileStateReopen(args: {
  writer: ProfileStateWriteWorkerClient
  error: unknown
  reopenPolicy: ProfileStateWriterReopenPolicy
  onFailure?: (error: Error) => void
  isCurrent: () => boolean
  clearWriter: () => void
}): void {
  if (!args.isCurrent()) {
    return
  }
  if (!isMissingWorkerBundleError(args.error) && !args.reopenPolicy.recordFailure(args.error)) {
    reportTerminalReopenFailure(args.onFailure, args.reopenPolicy.terminalFailure(args.error))
    return
  }
  args.clearWriter()
  void args.writer.abort().catch(() => {})
}

export async function reopenProfileStateWorker(args: {
  getInitialization: () => ProfileStateWriterInitialization
  reopenPolicy: ProfileStateWriterReopenPolicy
  onFailure?: (error: Error) => void
  createWorker: (init: ProfileStateWriterInitialization) => ProfileStateWriteWorkerClient
  getState: () => {
    writer: ProfileStateWriteWorkerClient | null
    stoppedFailure: Error | undefined
    closing: Promise<void> | undefined
  }
  setWriter: (writer: ProfileStateWriteWorkerClient | null) => void
  recordIdleReopen: () => void
}): Promise<ProfileStateWriteWorkerClient> {
  const { writer: existing, stoppedFailure, closing } = args.getState()
  if (existing) {
    await existing.ready
    return existing
  }
  if (stoppedFailure || closing) {
    throw stoppedFailure ?? closedProfileStateWriterError()
  }
  args.reopenPolicy.admit()
  const writer = args.createWorker(args.getInitialization())
  args.setWriter(writer)
  args.reopenPolicy.recordAttempt()
  try {
    await writer.ready
  } catch (error) {
    forgetFailedProfileStateReopen({
      writer,
      error,
      reopenPolicy: args.reopenPolicy,
      onFailure: args.onFailure,
      isCurrent: () => args.getState().writer === writer,
      clearWriter: () => args.setWriter(null)
    })
    throw error
  }
  args.reopenPolicy.recordSuccess()
  args.recordIdleReopen()
  return writer
}

/** Hands off an idle-stopped worker authority to an in-process SQLite authority at its last acknowledged revision. */
export async function retireWorkerAuthorityToSync(args: {
  getInitialization: () => ProfileStateWriterInitialization
  reopenPolicy: ProfileStateWriterReopenPolicy
  onFailure?: (error: Error) => void
  stopAndDrain: () => Promise<void>
  getState: () => {
    writer: ProfileStateWriteWorkerClient | null
    stoppedFailure: Error | undefined
    closing: Promise<void> | undefined
  }
  markRetired: () => void
  setTerminalFailure: (error: Error) => void
}): Promise<ProfileStateSqliteAuthority> {
  await args.stopAndDrain()
  const { writer, stoppedFailure, closing } = args.getState()
  if (stoppedFailure) {
    throw stoppedFailure
  }
  if (closing) {
    throw closedProfileStateWriterError()
  }
  if (writer !== null) {
    throw new Error('Cannot retire an active profile state worker')
  }
  try {
    const fallback = openSyncFallbackProfileStateAuthority(args.getInitialization())
    args.markRetired()
    args.reopenPolicy.recordSuccess()
    return fallback
  } catch (error) {
    if (!args.reopenPolicy.recordFailure(error)) {
      args.setTerminalFailure(error instanceof Error ? error : new Error(String(error)))
      reportTerminalReopenFailure(args.onFailure, args.reopenPolicy.terminalFailure(error))
    }
    throw error
  }
}

/** Opens an in-process SQLite authority fenced to the last acknowledged worker revision. */
export function openSyncFallbackProfileStateAuthority(
  initialization: ProfileStateWriterInitialization
): ProfileStateSqliteAuthority {
  // Backups rely on the worker bundle and must not run synchronously on main after bundle replacement.
  const authority = new ProfileStateSqliteAuthority(
    initialization.databasePath,
    initialization.profileId,
    { disableBackups: true }
  )
  try {
    authority.initializeFromRevision(initialization.revision)
  } catch (error) {
    try {
      authority.close()
    } catch {
      // Preserve the initialization failure (e.g. revision conflict).
    }
    throw error
  }
  console.warn(
    '[persistence] Profile writer worker bundle unavailable; falling back to in-process SQLite authority'
  )
  return authority
}
