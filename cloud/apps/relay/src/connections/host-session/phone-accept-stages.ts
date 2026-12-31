import type WebSocket from 'ws'
import type { RelayClientAcceptStage } from '../../observability/relay-runtime-observer.js'
import type { PendingHostDataReservation } from '../relay-connection-ledger.js'
import type { HostSessionContext } from './host-session-context.js'
import type { ClientAcceptTiming } from './session-connections.js'

// One phone's accept, timed stage by stage, and given up once the phone has hung up.
export class PhoneAcceptStages {
  private readonly startedAt: number
  private readonly stageMs: Record<RelayClientAcceptStage, number> = {
    assignment: 0,
    credential: 0,
    activity: 0
  }
  private stageStartedAt: number

  constructor(
    private readonly context: HostSessionContext,
    private readonly socket: WebSocket,
    private readonly capacityReservation: PendingHostDataReservation | undefined
  ) {
    this.startedAt = context.now()
    this.stageStartedAt = this.startedAt
  }

  finish(stage: RelayClientAcceptStage): void {
    const at = this.context.now()
    this.stageMs[stage] = at - this.stageStartedAt
    this.stageStartedAt = at
  }

  // Phones may hang up while serialized SQL waits; stop late accepts to avoid 10s leaked leases and host_data_reservation_already_bound.
  abandoned(stage: RelayClientAcceptStage, cleanup?: () => void): boolean {
    if (this.socket.readyState === this.socket.OPEN) {
      return false
    }
    this.capacityReservation?.release()
    cleanup?.()
    const elapsedMs = this.context.now() - this.startedAt
    this.context.observer.recordClientAcceptAbandoned?.(stage, elapsedMs)
    console.warn(JSON.stringify({ event: 'orca_relay_client_accept_abandoned', stage, elapsedMs }))
    return true
  }

  // Attach starts where the activity stage ended, so the conn-open send is
  // charged to it and no wall-clock gap goes unattributed.
  timing(): ClientAcceptTiming {
    return { startedAt: this.startedAt, connOpenAt: this.stageStartedAt, stageMs: this.stageMs }
  }
}
