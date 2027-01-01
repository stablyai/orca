import type WebSocket from 'ws'
import type { RawData } from 'ws'
import type { CredentialReservation } from '../../credentials/credential-store.js'
import type { RelayClientAcceptStage } from '../../observability/relay-runtime-observer.js'
import type { PendingHostDataReservation } from '../relay-connection-ledger.js'

// Carries the phone-side accept clock across to the desktop's data leg, which
// lands in a separate call and is the only place the accept is known to succeed.
export type ClientAcceptTiming = {
  startedAt: number
  connOpenAt: number
  stageMs: Record<RelayClientAcceptStage, number>
}

// True for the client's first frame when the relay itself consumed it.
export type LeadingClientFrameDrop = (data: RawData, binary: boolean) => boolean

// A phone told to wait while its host dials the data leg.
export type PendingConnection = {
  readonly connId: string
  readonly connTicket: string
  readonly reservation: CredentialReservation
  readonly client: WebSocket
  readonly attachTimer: ReturnType<typeof setTimeout>
  readonly credentialActivityId: string | null
  // `memory`: a resume admitted from the seat, which writes no activity leases.
  readonly phonePath: 'db' | 'memory'
  readonly capacityReservation?: PendingHostDataReservation
  readonly timing: ClientAcceptTiming
  readonly earlyE2eeRequested?: boolean
  readonly consumeLeadingClientFrame?: () => LeadingClientFrameDrop | undefined
}

type CloseSplice = (code?: number, reason?: string) => void

// One host's phones: waiting for the data leg, attached, and spliced.
export class SessionConnections {
  private readonly pending = new Map<string, PendingConnection>()
  private readonly reserving = new Set<string>()
  private readonly attached = new Set<string>()
  private readonly splices = new Map<string, CloseSplice>()
  // Capture before teardown drains maps or control-close logs report zero destroyed work.
  private countsAtClose: { splices: number; pending: number } | null = null

  get attachedCount(): number {
    return this.attached.size
  }

  get pendingCount(): number {
    return this.pending.size
  }

  tryReserveAdmission(connId: string, limit: number): boolean {
    if (this.attached.size + this.pending.size + this.reserving.size >= limit) {
      return false
    }
    this.reserving.add(connId)
    return true
  }

  releaseAdmission(connId: string): void {
    this.reserving.delete(connId)
  }

  get spliceCount(): number {
    return this.splices.size
  }

  attachedIds(): string[] {
    return [...this.attached]
  }

  pendingConnections(): Iterable<PendingConnection> {
    return this.pending.values()
  }

  pendingIds(): Iterable<string> {
    return this.pending.keys()
  }

  pendingOf(connId: string): PendingConnection | undefined {
    return this.pending.get(connId)
  }

  addPending(pending: PendingConnection): void {
    this.pending.set(pending.connId, pending)
  }

  removePending(connId: string): void {
    this.pending.delete(connId)
  }

  clearPending(): void {
    this.pending.clear()
  }

  attach(connId: string): void {
    this.attached.add(connId)
  }

  isAttached(connId: string): boolean {
    return this.attached.has(connId)
  }

  addSplice(connId: string, close: CloseSplice): void {
    this.splices.set(connId, close)
  }

  detach(connId: string): void {
    this.attached.delete(connId)
    this.splices.delete(connId)
  }

  closeSplices(code?: number, reason?: string): void {
    for (const close of this.splices.values()) {
      close(code, reason)
    }
  }

  keepCountsForCloseLog(): void {
    this.countsAtClose ??= { splices: this.splices.size, pending: this.pending.size }
  }

  countsForCloseLog(): { splices: number; pending: number } {
    return this.countsAtClose ?? { splices: this.splices.size, pending: this.pending.size }
  }
}
