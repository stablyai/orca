import { MemoryResumeConfirmations } from '../../credentials/memory-resume-confirmations.js'
import { RelayStoreError } from '../../credentials/credential-store.js'
import { isRelayDatabaseTransientError } from '../../database/relay-database-transient-error.js'
import type {
  PhoneConnectionLog,
  PhoneDatabaseCause
} from '../../observability/phone-connection-log.js'
import { deactivateBasisBestEffort } from './deferred-releases.js'
import type { HostSessionContext } from './host-session-context.js'
import type { PendingConnection } from './session-connections.js'

export function databaseCause(error: unknown): PhoneDatabaseCause {
  return isRelayDatabaseTransientError(error) ? 'database_transient' : 'error'
}

type ResumeConfirm = Parameters<MemoryResumeConfirmations['confirm']>[0]

// What an attached phone's credential rests on, until the host confirms it: the cell's own
// record for a memory resume, a Postgres row for everything else.
export class PhoneConfirmations {
  private readonly inMemory: MemoryResumeConfirmations

  constructor(
    private readonly context: HostSessionContext,
    private readonly phoneLog: PhoneConnectionLog
  ) {
    this.inMemory = new MemoryResumeConfirmations(context.store, context.now, (error) => {
      context.observer.recordResumeRenewalFailure?.()
      phoneLog.renewalFailed(databaseCause(error))
    })
  }

  openMemoryBasis(
    { connId, reservation }: PendingConnection,
    owningControlGeneration: number,
    deadline: number
  ): void {
    if (
      reservation.acceptedCredentialVersion === undefined ||
      reservation.acceptedAs === undefined
    ) {
      throw new Error('memory basis needs an accepted resume credential')
    }
    this.inMemory.open({
      basisConnId: connId,
      userId: reservation.userId,
      relayHostId: reservation.relayHostId,
      relayDeviceId: reservation.relayDeviceId,
      acceptedCredentialVersion: reservation.acceptedCredentialVersion,
      acceptedAs: reservation.acceptedAs,
      owningControlGeneration,
      deadline
    })
  }

  closeBasis(pending: PendingConnection): void {
    if (pending.phonePath === 'memory') {
      this.inMemory.close(pending.connId)
    } else {
      deactivateBasisBestEffort(this.context, pending.connId)
    }
  }

  pathOf(confirm: ResumeConfirm): 'db' | 'memory' {
    return this.inMemory.owns(confirm) ? 'memory' : 'db'
  }

  confirmInMemory(confirm: ResumeConfirm): ReturnType<MemoryResumeConfirmations['confirm']> {
    return this.inMemory.confirm(confirm)
  }

  // Never the raw message as a key: pg errors can carry the database URL.
  recordFailure(error: unknown, phonePath: 'db' | 'memory'): void {
    const code = error instanceof RelayStoreError ? error.code : databaseCause(error)
    this.context.observer.recordResumeConfirmFailure?.(code)
    this.phoneLog.confirmFailed(code, phonePath)
  }
}
