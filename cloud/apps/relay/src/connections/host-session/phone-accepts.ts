import { randomBytes, randomUUID } from 'node:crypto'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type WebSocket from 'ws'
import {
  type CredentialReservation,
  INVITE_BUSY,
  type RelayCredentialStore
} from '../../credentials/credential-store.js'
import type { PhoneConnectionLog } from '../../observability/phone-connection-log.js'
import type { HostCloseReasonMemory } from '../host-close-reason-memory.js'
import { phonePathEffective } from './cell-reserve-admission.js'
import { failReservationBestEffort, releaseActivitySettled } from './deferred-releases.js'
import type { HostDrains } from './host-drains.js'
import { hostSessionKey, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'
import type { IdleCutovers } from './idle-cutovers.js'
import type { PendingConnections, PhoneDial } from './pending-connections.js'
import { PhoneAcceptStages } from './phone-accept-stages.js'
import { databaseCause } from './phone-confirmations.js'
import { rejectPhone } from './phone-rejection.js'
import type { SeatDemotions } from './seat-demotions.js'

// Per-host cap on this relay; relay-edge enforces its own 32-connection limit.
const MAX_CONNECTIONS_PER_HOST = 8

// Admits phones by credential and asks their host to dial the data leg.
export class PhoneAccepts {
  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly hostCloseReasons: HostCloseReasonMemory,
    private readonly idleCutovers: IdleCutovers,
    private readonly drains: HostDrains,
    private readonly demotions: SeatDemotions,
    private readonly pendingConnections: PendingConnections,
    private readonly phoneLog: PhoneConnectionLog
  ) {}

  async accept(dial: PhoneDial): Promise<void> {
    const release = this.idleCutovers.beginWork(dial.hostId)
    if (!release) {
      dial.capacityReservation?.release()
      rejectPhone(this.context, dial.socket, RELAY_CLOSE_CODE.WRONG_CELL)
      return
    }
    try {
      await this.acceptUnfenced(dial)
    } finally {
      release()
    }
  }

  private async acceptUnfenced(dial: PhoneDial): Promise<void> {
    const { socket, hostId, credential, capacityReservation } = dial
    const { config, store, assignments, observer } = this.context
    const reject = (code: number, closeReason?: Parameters<typeof rejectPhone>[3]): void =>
      rejectPhone(this.context, socket, code, closeReason)
    // Paced drains tell hosts minutes apart; reject phones only after their host is told or the entire window becomes an outage.
    if (this.drains.hasToldHost(hostId)) {
      capacityReservation?.release()
      reject(RELAY_CLOSE_CODE.DRAINING)
      return
    }
    const stages = new PhoneAcceptStages(this.context, socket, capacityReservation)
    // Memory phone path: a resume is admitted from one device read and the seat, writing no leases.
    let memoryReservation: CredentialReservation | null = null
    let memoryMissedDevice = false
    if (config.role === 'cell' && phonePathEffective(this.context) === 'memory') {
      stages.finish('assignment')
      let found: Awaited<ReturnType<RelayCredentialStore['lookupResume']>>
      try {
        found = await store.lookupResume(hostId, credential)
      } catch (error) {
        // Never the invite path: an unread device is not a missing one.
        capacityReservation?.release()
        observer.recordPhoneAcceptDatabaseError?.()
        this.phoneLog.databaseError(databaseCause(error))
        reject(RELAY_CLOSE_CODE.DRAINING)
        return
      }
      if (stages.abandoned('credential')) {
        return
      }
      // The switch turned off during the read: today's whole path, never a lease-less memory phone.
      if (phonePathEffective(this.context) === 'memory') {
        if (found.outcome === 'refused') {
          capacityReservation?.release()
          observer.recordAuth(false)
          reject(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL)
          return
        }
        if (found.outcome === 'resume') {
          memoryReservation = found.reservation
        } else {
          memoryMissedDevice = true
        }
      }
    }
    const reservation =
      memoryReservation ??
      (await this.reserveCredentialFromDatabase(dial, memoryMissedDevice, stages))
    if (!reservation) {
      return
    }
    observer.recordAuth(true)
    if (
      stages.abandoned('credential', () => failReservationBestEffort(this.context, reservation))
    ) {
      return
    }
    stages.finish('credential')
    const sessionKey = hostSessionKey(reservation.userId, hostId)
    const session = this.sessions.at(sessionKey)
    if (session?.socket && this.demotions.hasSocket(sessionKey, session.socket)) {
      capacityReservation?.release()
      await store.failReservation(reservation)
      reject(RELAY_CLOSE_CODE.DRAINING)
      return
    }
    if (
      !session ||
      session.state !== 'active' ||
      !session.socket ||
      session.socket.readyState !== session.socket.OPEN
    ) {
      capacityReservation?.release()
      if (memoryReservation) {
        await this.rejectMissedSeat(socket, reservation, sessionKey)
        return
      }
      await store.failReservation(reservation)
      // The only rejection that can name a cause: the host is genuinely absent.
      // The attach-deadline 4404 below fires while control is still connected.
      reject(RELAY_CLOSE_CODE.HOST_OFFLINE, this.hostCloseReasons.read(sessionKey))
      return
    }
    const controlSocket = session.socket
    const connId = randomUUID()
    if (!session.connections.tryReserveAdmission(connId, MAX_CONNECTIONS_PER_HOST)) {
      capacityReservation?.release()
      await store.failReservation(reservation)
      reject(RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
      return
    }
    try {
      const connTicket = randomBytes(32).toString('base64url')
      const identity = { userId: reservation.userId, relayHostId: hostId }
      const activityKind = reservation.credentialKind === 'invite' ? 'invite' : 'confirmation'
      const credentialActivityId =
        config.role === 'cell' && !memoryReservation ? `${activityKind}:${connId}` : null
      if (credentialActivityId) {
        try {
          await assignments.acquireActivity(identity, {
            activityId: credentialActivityId,
            kind: activityKind,
            cellId: config.cellId
          })
        } catch {
          session.connections.releaseAdmission(connId)
          capacityReservation?.release()
          await store.failReservation(reservation)
          reject(RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
          return
        }
      }
      const releaseLeases = (): void => {
        failReservationBestEffort(this.context, reservation)
        if (credentialActivityId) {
          void releaseActivitySettled(this.context, identity, credentialActivityId)
        }
      }
      if (stages.abandoned('activity', releaseLeases)) {
        return
      }
      // Admission may have crossed a drain or control replacement while persisting activity.
      if (
        this.drains.hasToldHost(hostId) ||
        this.sessions.at(sessionKey) !== session ||
        session.state !== 'active' ||
        session.socket !== controlSocket ||
        controlSocket.readyState !== controlSocket.OPEN
      ) {
        capacityReservation?.release()
        releaseLeases()
        reject(RELAY_CLOSE_CODE.WRONG_CELL)
        return
      }
      session.connections.releaseAdmission(connId)
      // Recheck after awaiting activity persistence in case another path added a connection.
      if (
        session.connections.attachedCount + session.connections.pendingCount >=
        MAX_CONNECTIONS_PER_HOST
      ) {
        capacityReservation?.release()
        releaseLeases()
        reject(RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
        return
      }
      stages.finish('activity')
      this.pendingConnections.open(session, {
        dial,
        controlSocket,
        reservation,
        credentialActivityId,
        phonePath: memoryReservation ? 'memory' : 'db',
        connId,
        connTicket,
        stages,
        releaseLeases
      })
    } finally {
      session.connections.releaseAdmission(connId)
    }
  }

  // Today's credential path: invites, and every resume while the phone path is db. `deviceMissed`:
  // the memory path already found no device row, so only the invite lookup is left.
  private async reserveCredentialFromDatabase(
    { socket, hostId, credential, capacityReservation }: PhoneDial,
    deviceMissed: boolean,
    stages: PhoneAcceptStages
  ): Promise<CredentialReservation | null> {
    const { config, store, assignments, observer } = this.context
    if (config.role === 'cell') {
      // Check abandonment between pooled round trips so departed phones cannot drive the rest of the lookup chain.
      let outerIdentity = deviceMissed ? null : await store.resolveResume(hostId, credential)
      if (stages.abandoned('assignment')) {
        return null
      }
      if (!outerIdentity) {
        outerIdentity = await store.resolveInviteForMove(hostId, credential)
        if (stages.abandoned('assignment')) {
          return null
        }
      }
      const assignment = outerIdentity
        ? await assignments.resolve({ userId: outerIdentity.userId, relayHostId: hostId })
        : null
      if (!assignment || assignment.cellId !== config.cellId) {
        capacityReservation?.release()
        observer.recordAuth(false)
        rejectPhone(this.context, socket, RELAY_CLOSE_CODE.WRONG_CELL)
        return null
      }
      if (stages.abandoned('assignment')) {
        return null
      }
    }
    stages.finish('assignment')
    const reservation = await store.reserveCredential(hostId, credential)
    if (reservation === null || reservation === INVITE_BUSY) {
      capacityReservation?.release()
      observer.recordAuth(false)
      rejectPhone(
        this.context,
        socket,
        reservation === INVITE_BUSY
          ? RELAY_CLOSE_CODE.LIMIT_EXCEEDED
          : RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
      )
      return null
    }
    return reservation
  }

  // One assignment read distinguishes moved/offline for missing seats; rows naming this cell may be lost ledger writes (up to 10min), so log them.
  private async rejectMissedSeat(
    socket: WebSocket,
    reservation: CredentialReservation,
    sessionKey: string
  ): Promise<void> {
    const { config, assignments } = this.context
    let elsewhere: boolean
    try {
      const row = await assignments.resolve({
        userId: reservation.userId,
        relayHostId: reservation.relayHostId
      })
      elsewhere = row !== null && row.cellId !== config.cellId
      if (row?.cellId === config.cellId) {
        this.phoneLog.missRowNamesHere(reservation.relayHostId)
      }
    } catch (error) {
      this.phoneLog.missReadError(databaseCause(error))
      elsewhere = true
    }
    if (elsewhere) {
      rejectPhone(this.context, socket, RELAY_CLOSE_CODE.WRONG_CELL)
      return
    }
    rejectPhone(
      this.context,
      socket,
      RELAY_CLOSE_CODE.HOST_OFFLINE,
      this.hostCloseReasons.read(sessionKey)
    )
  }
}
