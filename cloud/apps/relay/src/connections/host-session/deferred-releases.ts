import type { CredentialReservation } from '../../credentials/credential-store.js'
import type { HostSession } from './host-session.js'
import type { HostSessionContext, RelayIdentityKey } from './host-session-context.js'

// Never rejects, so a caller may wait on it without handling the failure again.
export async function releaseActivitySettled(
  { assignments }: Pick<HostSessionContext, 'assignments'>,
  identity: RelayIdentityKey,
  activityId: string
): Promise<void> {
  try {
    await assignments.releaseActivity(identity, activityId)
  } catch {
    // Why: expiry cleanup is the durable fallback; a transient SQL failure while
    // closing a socket must not become an unhandled rejection that kills the cell.
    console.warn('[orca-relay] activity release deferred to lease cleanup')
  }
}

export function releaseControlActivity(
  context: Pick<HostSessionContext, 'assignments'>,
  session: HostSession
): Promise<void> | undefined {
  if (!session.lease.activityId) {
    return undefined
  }
  return releaseActivitySettled(context, session.storeIdentity, session.lease.activityId)
}

export function failReservationBestEffort(
  { store }: Pick<HostSessionContext, 'store'>,
  reservation: CredentialReservation
): void {
  // Why: reservation deadlines and basis cleanup are durable recovery paths;
  // transient SQL errors during socket callbacks must stay process-contained.
  void store.failReservation(reservation).catch(() => {
    console.warn('[orca-relay] reservation release deferred to credential cleanup')
  })
}

export function deactivateBasisBestEffort(
  { store }: Pick<HostSessionContext, 'store'>,
  connId: string
): void {
  void store.deactivateBasis(connId).catch(() => {
    console.warn('[orca-relay] basis deactivation deferred to credential cleanup')
  })
}
