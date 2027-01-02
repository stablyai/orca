import type { DaemonClient } from '../../transport/client/daemon-client'
import { meterDaemonBusyReply } from '../../observability/daemon-busy-reply'
import { trackDaemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { DaemonPtyAdapterOptions } from './daemon-pty-adapter-options'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import type { DaemonPtyIdleRetirement } from './daemon-pty-idle-retirement'
import type { DaemonPtyPreservedHostLoss } from './daemon-pty-preserved-host-loss'
import type { DaemonPtyProducers } from './daemon-pty-producers'
import type { DaemonPtySessions } from './daemon-pty-sessions'

type ConnectionWatchParts = {
  releaseHeldEvents: () => void
  client: DaemonClient
  closure: Pick<DaemonPtyClosure, 'adoptionClosed'>
  sessions: Pick<DaemonPtySessions, 'inventory'>
  producers: Pick<DaemonPtyProducers, 'owePausedResumes'>
  focusTracker: Pick<DaemonPtyFocusTracker, 'reset'>
  respawn: Pick<DaemonPtyDaemonRespawn, 'canRespawn'>
  recovery: Pick<
    DaemonPtyDaemonRecovery,
    | 'awaitActiveSessions'
    | 'needsReplacementInventory'
    | 'reconcileReplacementSessions'
    | 'recoverAfterEndpointLoss'
  >
  hostLoss: Pick<DaemonPtyPreservedHostLoss, 'recoverAfterEndpointLoss'>
  audit: Pick<DaemonPtyIdentityAudit, 'observeAuditFailure' | 'onDaemonIdentityChanged'>
  retirement: Pick<DaemonPtyIdleRetirement, 'reconcileRetiredAdmission'>
  onAuthenticatedIdentity: DaemonPtyAdapterOptions['onAuthenticatedIdentity']
}

/** Reacts to the daemon connecting, dropping or being replaced. Listeners run in the order added. */
export function watchDaemonConnection(parts: ConnectionWatchParts): {
  stopWatchingRetirement: () => void
  stopWatchingConnection: () => void
} {
  const { client, closure, sessions, producers, focusTracker } = parts
  const { respawn, recovery, hostLoss, audit, retirement } = parts
  trackDaemonConnectionOrdinal(client)
  const stops = [
    meterDaemonBusyReply(client),
    client.connectedListeners.add(() => {
      const identity = client.getDaemonIdentity()
      if (identity) {
        parts.onAuthenticatedIdentity?.(identity)
      }
    }),
    client.onDisconnected(() => {
      sessions.inventory.reset()
      if (!closure.adoptionClosed) {
        recovery.awaitActiveSessions()
      }
      producers.owePausedResumes()
      audit.observeAuditFailure('transport_closed')
    }),
    client.onConnectionClosed(parts.releaseHeldEvents),
    parts.releaseHeldEvents,
    client.onConnectionClosed(() => focusTracker.reset()),
    () => focusTracker.reset()
  ]
  const stopWatchingRetirement = client.connectedListeners.add(() =>
    retirement.reconcileRetiredAdmission()
  )
  if (respawn.canRespawn) {
    const reconcile = (): void => {
      void recovery
        .reconcileReplacementSessions()
        .catch((error: unknown) =>
          console.warn('[daemon] Replacement terminal inventory failed:', error)
        )
    }
    stops.push(
      audit.onDaemonIdentityChanged(reconcile),
      client.connectedListeners.add(() => {
        if (recovery.needsReplacementInventory) {
          reconcile()
        }
      })
    )
  }
  // Added after the listener above, which marks the sessions awaiting recovery first.
  stops.push(
    client.onDisconnected(() =>
      (respawn.canRespawn ? recovery : hostLoss).recoverAfterEndpointLoss()
    )
  )
  return {
    stopWatchingRetirement,
    stopWatchingConnection: () => stops.forEach((stop) => stop())
  }
}
