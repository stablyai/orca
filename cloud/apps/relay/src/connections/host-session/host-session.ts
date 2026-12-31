import { randomBytes } from 'node:crypto'
import type WebSocket from 'ws'
import type { RelayTokenClaims } from '../../authentication/relay-token-verifier.js'
import { ControlActivityLease } from './control-activity-lease.js'
import { ControlLiveness } from './control-liveness.js'
import { hostSessionKey, type RelayIdentityKey } from './host-session-context.js'
import { RegionalDrain } from './regional-drain.js'
import { SessionConnections } from './session-connections.js'

type HostState = 'active' | 'orphaned' | 'drain-only' | 'closed'

// Who the token speaks for; only its expiry may change across a refresh or a resume.
export function sameHostIdentity(current: RelayTokenClaims, next: RelayTokenClaims): boolean {
  return (
    next.sub === current.sub &&
    next.prof === current.prof &&
    next.org === current.org &&
    next.relayHostId === current.relayHostId
  )
}

type ControlBinding = {
  socket: WebSocket
  identity: RelayTokenClaims
  assignmentEpoch: number
  appVersion: string
  controlActivityId: string | null
}

// One host generation on this cell. It outlives its control socket by the orphan grace, so a
// resumed control finds its phones still attached.
export class HostSession {
  readonly key: string
  readonly generation: number
  readonly controlResumeSecret = randomBytes(32).toString('base64url')
  readonly connections = new SessionConnections()
  readonly regionalDrain = new RegionalDrain()
  readonly liveness: ControlLiveness
  readonly lease: ControlActivityLease
  private currentIdentity: RelayTokenClaims
  private currentEpoch: number
  // Refresh on rebind to attribute churn to the closing socket’s build.
  private currentAppVersion: string
  private currentState: HostState = 'active'
  private currentSocket: WebSocket | null
  private wiredAt: number
  private leaseEndsAt: number
  private revision = 0
  private orphanTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    control: ControlBinding & {
      generation: number
      wiredAt: number
      leaseExpiresAt: number
      lastPongAt: number
      renewalDueAt: number
    }
  ) {
    this.key = hostSessionKey(control.identity.sub, control.identity.relayHostId)
    this.generation = control.generation
    this.currentIdentity = control.identity
    this.currentEpoch = control.assignmentEpoch
    this.currentAppVersion = control.appVersion
    this.currentSocket = control.socket
    this.wiredAt = control.wiredAt
    this.leaseEndsAt = control.leaseExpiresAt
    this.liveness = new ControlLiveness(control.lastPongAt)
    this.lease = new ControlActivityLease(control.controlActivityId, control.renewalDueAt)
  }

  get identity(): RelayTokenClaims {
    return this.currentIdentity
  }

  get relayHostId(): string {
    return this.currentIdentity.relayHostId
  }

  // How the assignment and credential stores name this host.
  get storeIdentity(): RelayIdentityKey {
    return { userId: this.currentIdentity.sub, relayHostId: this.relayHostId }
  }

  get assignmentEpoch(): number {
    return this.currentEpoch
  }

  get appVersion(): string {
    return this.currentAppVersion
  }

  get state(): HostState {
    return this.currentState
  }

  get socket(): WebSocket | null {
    return this.currentSocket
  }

  // When the current control socket was wired; a rebind restarts it.
  get controlWiredAt(): number {
    return this.wiredAt
  }

  get leaseExpiresAt(): number {
    return this.leaseEndsAt
  }

  // Moves whenever a drain or a rebind changes who may act for this session.
  get authorityRevision(): number {
    return this.revision
  }

  get isClosed(): boolean {
    return this.currentState === 'closed'
  }

  // The feed must list it: it holds its socket and is seated, active or draining.
  get isSeated(): boolean {
    return (
      this.currentSocket !== null &&
      (this.currentState === 'active' || this.currentState === 'drain-only')
    )
  }

  bumpAuthorityRevision(): void {
    this.revision += 1
  }

  // Use the newly verified expiry or predecessor’s expired token would close every successful resume at the next heartbeat.
  adoptLaterExpiry(verified: RelayTokenClaims): void {
    if (verified.exp > this.currentIdentity.exp) {
      this.currentIdentity = verified
    }
  }

  // The same generation on a new control socket.
  rebind(control: ControlBinding): void {
    this.bumpAuthorityRevision()
    this.currentEpoch = control.assignmentEpoch
    // A memory-admitted control rebound through the database now holds a lease (the same
    // id today, since a rebind keeps its generation).
    if (control.controlActivityId) {
      this.lease.adopt(control.controlActivityId)
    }
    this.currentSocket = control.socket
    this.adoptLaterExpiry(control.identity)
    this.currentState = this.regionalDrain.attemptId ? 'drain-only' : 'active'
    this.currentAppVersion = control.appVersion
  }

  extendControlLease(leaseExpiresAt: number): void {
    this.leaseEndsAt = leaseExpiresAt
  }

  markWired(at: number): void {
    this.wiredAt = at
  }

  // Both return whether the state changed.
  enterDrainOnly(): boolean {
    const changed = this.currentState !== 'drain-only'
    this.currentState = 'drain-only'
    return changed
  }

  enterActive(): boolean {
    const changed = this.currentState !== 'active'
    this.currentState = 'active'
    return changed
  }

  loseSocket(): void {
    this.currentSocket = null
    this.currentState = this.regionalDrain.attemptId ? 'drain-only' : 'orphaned'
    this.stopHeartbeat()
  }

  close(): void {
    this.currentState = 'closed'
  }

  startHeartbeat(beat: () => void, intervalMs: number): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
    }
    this.heartbeatTimer = setInterval(beat, intervalMs)
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
    }
    this.heartbeatTimer = null
  }

  startOrphanGrace(expire: () => void, graceMs: number): void {
    this.orphanTimer = setTimeout(expire, graceMs)
  }

  endOrphanGrace(): void {
    if (this.orphanTimer) {
      clearTimeout(this.orphanTimer)
    }
    this.orphanTimer = null
  }

  stopTimers(): void {
    this.stopHeartbeat()
    this.endOrphanGrace()
    this.regionalDrain.cancelClose()
  }
}

export function sessionPlacementLogFields(session: HostSession) {
  return {
    assignmentEpoch: session.assignmentEpoch,
    controlGeneration: session.generation,
    drainMode: session.regionalDrain.attemptId ? 'deadline' : 'none'
  }
}
