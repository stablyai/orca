import { timingSafeEqual } from 'node:crypto'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import type { RelayClientAcceptTimedStage } from '../../observability/relay-runtime-observer.js'
import {
  type ProcessQueuedByteBudget,
  type SpliceCloseInfo,
  wireSplice
} from '../splice-forwarder.js'
import { sendFrame } from './control-frames.js'
import { failReservationBestEffort, releaseActivitySettled } from './deferred-releases.js'
import type { HostDrains } from './host-drains.js'
import { type HostSession, sessionPlacementLogFields } from './host-session.js'
import { cellLogIdentity, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { IdleCutovers } from './idle-cutovers.js'
import type { PendingConnections } from './pending-connections.js'
import type { PhoneConfirmations } from './phone-confirmations.js'
import { rejectPhone } from './phone-rejection.js'
import type { PendingConnection } from './session-connections.js'

type HostDataDial = {
  socket: WebSocket
  connId: string
  connTicket: string
  generation: number
  earlyE2eeReady?: string | null
  attachedByUpgrade: boolean
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB)
}

// Wall clock can step backwards mid-accept; a negative latency would poison the
// percentiles it feeds.
function nonNegativeMs(elapsedMs: number): number {
  return Math.max(0, elapsedMs)
}

function logAbnormalSpliceClose(session: HostSession, closeInfo: SpliceCloseInfo): void {
  // Only abnormal closes are logged; routine peer disconnects would be
  // one line per phone backgrounding.
  if (
    closeInfo.code === RELAY_CLOSE_CODE.LIMIT_EXCEEDED ||
    closeInfo.trigger.includes('error') ||
    closeInfo.trigger.includes('oversize')
  ) {
    console.warn(
      `[orca-relay] splice closed host=${relayHostLogDigest(session.relayHostId)}` +
        ` trigger=${closeInfo.trigger} code=${closeInfo.code}` +
        ` reason=${JSON.stringify(closeInfo.reason)}`
    )
  }
}

// Joins a host's data leg to the phone waiting for it.
export class HostDataAttachments {
  constructor(
    private readonly context: HostSessionContext,
    private readonly queuedByteBudget: ProcessQueuedByteBudget,
    private readonly sessions: HostSessions,
    private readonly idleCutovers: IdleCutovers,
    private readonly drains: HostDrains,
    private readonly pendingConnections: PendingConnections,
    private readonly confirmations: PhoneConfirmations
  ) {}

  canAttachEarly(
    connId: string,
    connTicket: string,
    generation: number,
    earlyE2eeReady: string | null
  ): { ok: boolean; forwardE2eeReady: boolean } {
    const owner = this.pendingConnections.ownerOf(connId)
    const pending = owner?.connections.pendingOf(connId)
    if (
      !owner ||
      !pending ||
      !timingSafeEqualUtf8(pending.connTicket, connTicket) ||
      owner.generation !== generation ||
      (owner.state !== 'active' && owner.state !== 'drain-only') ||
      pending.client.readyState !== pending.client.OPEN
    ) {
      return { ok: false, forwardE2eeReady: false }
    }
    return { ok: true, forwardE2eeReady: Boolean(earlyE2eeReady && pending.earlyE2eeRequested) }
  }

  async attach(dial: HostDataDial): Promise<boolean> {
    const owner = this.pendingConnections.ownerOf(dial.connId)
    const release = owner ? this.idleCutovers.beginWork(owner.relayHostId) : () => {}
    if (!release) {
      dial.socket.close(RELAY_CLOSE_CODE.WRONG_CELL, 'idle cutover in progress')
      return false
    }
    try {
      return await this.attachUnfenced(dial, owner)
    } finally {
      release()
    }
  }

  private async attachUnfenced(
    dial: HostDataDial,
    session: HostSession | undefined
  ): Promise<boolean> {
    const { socket, connId } = dial
    const { config, store, assignments, observer, now } = this.context
    const pending = session?.connections.pendingOf(connId)
    if (
      !session ||
      !pending ||
      !timingSafeEqualUtf8(pending.connTicket, dial.connTicket) ||
      session.generation !== dial.generation ||
      (session.state !== 'active' && session.state !== 'drain-only')
    ) {
      observer.recordAuth(false)
      socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid host data ticket')
      return false
    }
    observer.recordAuth(true)
    const attachedAt = now()
    clearTimeout(pending.attachTimer)
    this.pendingConnections.remove(session, connId)
    session.connections.attach(connId)
    const basisDeadline =
      pending.reservation.credentialKind === 'resume'
        ? now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs
        : pending.reservation.leaseExpiresAt
    const identity = {
      userId: pending.reservation.userId,
      relayHostId: pending.reservation.relayHostId
    }
    const spliceActivityId =
      config.role === 'cell' && pending.phonePath === 'db' ? `splice:${connId}` : null
    const releaseActivities = (): void => {
      if (spliceActivityId) {
        void releaseActivitySettled(this.context, identity, spliceActivityId)
      }
      if (pending.credentialActivityId) {
        void releaseActivitySettled(this.context, identity, pending.credentialActivityId)
      }
    }
    try {
      if (spliceActivityId) {
        await assignments.acquireActivity(identity, {
          activityId: spliceActivityId,
          kind: 'splice',
          cellId: config.cellId
        })
      }
      if (pending.phonePath === 'memory') {
        this.confirmations.openMemoryBasis(pending, session.generation, basisDeadline)
      } else {
        await store.recordConnectionBasis({
          ...pending.reservation,
          basisConnId: connId,
          owningControlGeneration: session.generation,
          deadline: basisDeadline
        })
      }
    } catch {
      session.connections.detach(connId)
      pending.capacityReservation?.release()
      // Not awaited: the same outage can fail it, and the phone must still be turned away.
      failReservationBestEffort(this.context, pending.reservation)
      releaseActivities()
      rejectPhone(this.context, pending.client, RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
      socket.close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'basis persistence failed')
      return false
    }
    // Already admitted attachments may finish a regional drain, but never a retired generation.
    if (
      this.drains.hasToldHost(identity.relayHostId) ||
      !this.sessions.isCurrent(session) ||
      session.isClosed ||
      !session.connections.isAttached(connId) ||
      socket.readyState !== socket.OPEN ||
      pending.client.readyState !== pending.client.OPEN
    ) {
      session.connections.detach(connId)
      pending.capacityReservation?.release()
      this.confirmations.closeBasis(pending)
      failReservationBestEffort(this.context, pending.reservation)
      releaseActivities()
      rejectPhone(this.context, pending.client, RELAY_CLOSE_CODE.DRAINING)
      socket.close(RELAY_CLOSE_CODE.DRAINING, 'host retired during attachment')
      return false
    }
    return this.splice(session, pending, dial, attachedAt, releaseActivities)
  }

  private splice(
    session: HostSession,
    pending: PendingConnection,
    { socket, connId, earlyE2eeReady, attachedByUpgrade }: HostDataDial,
    attachedAt: number,
    releaseActivities: () => void
  ): boolean {
    const { observer, now } = this.context
    const dropLeadingClientFrame = pending.consumeLeadingClientFrame?.()
    const dropLeadingHostFrame = attachedByUpgrade
      ? (data: RawData, binary: boolean) =>
          !binary && data.toString().startsWith('{"type":"host-data-auth"')
      : undefined
    const close = wireSplice({
      client: pending.client,
      host: socket,
      budget: this.queuedByteBudget,
      ...(dropLeadingClientFrame ? { dropLeadingClientFrame } : {}),
      ...(dropLeadingHostFrame ? { dropLeadingHostFrame } : {}),
      onClose: () => {
        session.connections.detach(connId)
        this.confirmations.closeBasis(pending)
        releaseActivities()
      },
      onForwardedBytes: (bytes) => observer.recordForwardedBytes(bytes),
      onClosed: (closeInfo) => {
        observer.recordSpliceClose?.(closeInfo.trigger)
        logAbnormalSpliceClose(session, closeInfo)
      }
    })
    session.connections.addSplice(connId, close)
    if (pending.client.readyState !== pending.client.OPEN || socket.readyState !== socket.OPEN) {
      close()
      return false
    }
    const helloAt = now()
    const forwardE2eeReady = Boolean(earlyE2eeReady && pending.earlyE2eeRequested)
    sendFrame(pending.client, 'relay-hello', {
      ok: true,
      credentialKind: pending.reservation.credentialKind,
      leaseExpiresAt: pending.reservation.leaseExpiresAt,
      ...(pending.reservation.credentialKind === 'resume'
        ? {
            acceptedCredentialVersion: pending.reservation.acceptedCredentialVersion,
            acceptedAs: pending.reservation.acceptedAs,
            resumeExpiresAt: pending.reservation.resumeExpiresAt,
            ...(pending.reservation.graceExpiresAt === undefined
              ? {}
              : { graceExpiresAt: pending.reservation.graceExpiresAt })
          }
        : {}),
      ...(forwardE2eeReady ? { e2eeHelloForwarded: true } : {})
    })
    if (forwardE2eeReady && pending.client.readyState === pending.client.OPEN) {
      pending.client.send(earlyE2eeReady!)
    }
    this.recordAcceptCompleted(session, pending, attachedAt, helloAt)
    return true
  }

  // The stages tile the whole accept, so their sum is the total minus only the
  // clamping above: `basis` is the splice lease and connection-basis writes that
  // land between the host data leg and relay-hello.
  private recordAcceptCompleted(
    session: HostSession,
    pending: PendingConnection,
    attachedAt: number,
    helloAt: number
  ): void {
    const stageMs: Record<RelayClientAcceptTimedStage, number> = {
      assignment: nonNegativeMs(pending.timing.stageMs.assignment),
      credential: nonNegativeMs(pending.timing.stageMs.credential),
      activity: nonNegativeMs(pending.timing.stageMs.activity),
      attach: nonNegativeMs(attachedAt - pending.timing.connOpenAt),
      basis: nonNegativeMs(helloAt - attachedAt)
    }
    const totalMs = nonNegativeMs(helloAt - pending.timing.startedAt)
    this.context.observer.recordClientAcceptCompleted?.({
      totalMs,
      stageMs,
      phonePath: pending.phonePath
    })
    console.log(
      JSON.stringify({
        event: 'orca_relay_client_accept_completed',
        ...cellLogIdentity(this.context),
        ...sessionPlacementLogFields(session),
        credentialKind: pending.reservation.credentialKind,
        phonePath: pending.phonePath,
        stageMs,
        totalMs,
        relayHostIdDigest: relayHostLogDigest(session.relayHostId)
      })
    )
  }
}
