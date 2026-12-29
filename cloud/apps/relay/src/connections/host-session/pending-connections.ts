import { RELAY_CLOSE_CODE, RELAY_PHONE_CLOSE_REASON } from '@orca-cloud/relay-contract/close-codes'
import {
  MAX_EARLY_E2EE_HEADER_BYTES,
  RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO
} from '@orca-cloud/relay-contract/control-messages'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type WebSocket from 'ws'
import type { CredentialReservation } from '../../credentials/credential-store.js'
import type { PhoneConnectionLog } from '../../observability/phone-connection-log.js'
import type { PendingHostDataReservation } from '../relay-connection-ledger.js'
import { sendFrame } from './control-frames.js'
import { failReservationBestEffort, releaseActivitySettled } from './deferred-releases.js'
import type { HostCapabilities } from './host-capabilities.js'
import type { HostSession } from './host-session.js'
import type { HostSessionContext } from './host-session-context.js'
import type { PhoneAcceptStages } from './phone-accept-stages.js'
import { rejectPhone } from './phone-rejection.js'
import type { LeadingClientFrameDrop } from './session-connections.js'

export type EarlyPhoneFrames = {
  e2eeHello?: string
  consumeLeadingClientFrame?: () => LeadingClientFrameDrop | undefined
}

export type PhoneDial = {
  socket: WebSocket
  hostId: string
  credential: string
  capacityReservation?: PendingHostDataReservation
  early?: EarlyPhoneFrames
}

// An admitted phone, and how to give back what its connection holds.
type AdmittedPhone = {
  dial: PhoneDial
  controlSocket: WebSocket
  reservation: CredentialReservation
  credentialActivityId: string | null
  phonePath: 'db' | 'memory'
  connId: string
  connTicket: string
  stages: PhoneAcceptStages
  releaseLeases: () => void
}

// Which session owns each phone still waiting for its host's data leg.
export class PendingConnections {
  private readonly owners = new Map<string, HostSession>()

  constructor(
    private readonly context: HostSessionContext,
    private readonly capabilities: HostCapabilities,
    private readonly phoneLog: PhoneConnectionLog
  ) {}

  ownerOf(connId: string): HostSession | undefined {
    return this.owners.get(connId)
  }

  // Asks the host to dial this phone's data leg, and waits for it.
  open(session: HostSession, phone: AdmittedPhone): void {
    const { controlSocket, reservation, connId, connTicket, releaseLeases } = phone
    const { socket, capacityReservation, early } = phone.dial
    const attachTimer = setTimeout(() => {
      this.remove(session, connId)
      capacityReservation?.release()
      releaseLeases()
      this.recordAttachDeadline(session, reservation)
      // OTA phones redial this cell once, quickly: the control is still seated here.
      rejectPhone(
        this.context,
        socket,
        RELAY_CLOSE_CODE.HOST_OFFLINE,
        RELAY_PHONE_CLOSE_REASON.HOST_ATTACH_TIMEOUT
      )
    }, RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs)
    const e2eeHelloSent =
      typeof early?.e2eeHello === 'string' &&
      early.e2eeHello.length > 0 &&
      early.e2eeHello.length <= MAX_EARLY_E2EE_HEADER_BYTES &&
      this.capabilities.has(controlSocket, RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO)
    capacityReservation?.bind(connId)
    session.connections.addPending({
      connId,
      connTicket,
      reservation,
      client: socket,
      attachTimer,
      credentialActivityId: phone.credentialActivityId,
      phonePath: phone.phonePath,
      capacityReservation,
      timing: phone.stages.timing(),
      ...(e2eeHelloSent ? { earlyE2eeRequested: true } : {}),
      ...(early?.consumeLeadingClientFrame
        ? { consumeLeadingClientFrame: early.consumeLeadingClientFrame }
        : {})
    })
    this.owners.set(connId, session)
    sendFrame(controlSocket, 'conn-open', {
      connId,
      connTicket,
      kind: reservation.credentialKind,
      relayDeviceId: reservation.relayDeviceId,
      attachDeadlineMs: RELAY_PROTOCOL_LIMITS.hostAttachDeadlineMs,
      ...(e2eeHelloSent ? { e2eeHello: early!.e2eeHello } : {})
    })
    socket.once('close', () => {
      if (session.connections.pendingOf(connId)?.client !== socket) {
        return
      }
      clearTimeout(attachTimer)
      this.remove(session, connId)
      capacityReservation?.release()
      releaseLeases()
    })
  }

  remove(session: HostSession, connId: string): void {
    session.connections.removePending(connId)
    this.forgetOwner(session, connId)
  }

  forgetOwners(session: HostSession): void {
    for (const connId of session.connections.pendingIds()) {
      this.forgetOwner(session, connId)
    }
  }

  // Turns every waiting phone away, and returns the releases of the activities they held.
  rejectAll(session: HostSession, code: number): Promise<void>[] {
    const releases: Promise<void>[] = []
    for (const pending of session.connections.pendingConnections()) {
      this.forgetOwner(session, pending.connId)
      clearTimeout(pending.attachTimer)
      pending.capacityReservation?.release()
      failReservationBestEffort(this.context, pending.reservation)
      if (pending.credentialActivityId) {
        const { userId, relayHostId } = pending.reservation
        releases.push(
          releaseActivitySettled(
            this.context,
            { userId, relayHostId },
            pending.credentialActivityId
          )
        )
      }
      rejectPhone(this.context, pending.client, code)
    }
    // Or each phone's close would give the same things back a second time.
    session.connections.clearPending()
    return releases
  }

  private forgetOwner(session: HostSession, connId: string): void {
    if (this.owners.get(connId) === session) {
      this.owners.delete(connId)
    }
  }

  private recordAttachDeadline(
    { relayHostId, liveness, controlWiredAt }: HostSession,
    reservation: CredentialReservation
  ): void {
    const now = this.context.now()
    const msSinceLastPong = liveness.msSinceLastPong(now)
    this.context.observer.recordPhoneAttachDeadline?.()
    this.phoneLog.attachDeadline(relayHostId, {
      credentialKind: reservation.credentialKind,
      msSinceLastPong,
      pingOutstanding: liveness.pingOutstanding,
      controlAgeMs: now - controlWiredAt,
      controlRttMs: liveness.latestRttMs,
      pong: msSinceLastPong > RELAY_PROTOCOL_LIMITS.controlPingIntervalMs ? 'stale' : 'fresh'
    })
  }
}
