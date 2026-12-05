import { registerPooledProviderRelayChat } from '../../provider-relay/app-provider-relays'
import type { ProviderRelayHandBack } from '../../provider-relay/provider-relay-detach-policy-for'
import { endProviderRelayPooledRunPart } from '../../provider-relay/provider-relay-placed-records'
import { PooledRelayKeep } from '../../provider-relay/provider-relay-pooled-keep'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import {
  acpKeptAgent,
  acpKeptSessionIds,
  restorableAcpSession
} from '../process/acp-kept-agent-state'
import { AcpKeptSession } from '../process/acp-kept-session'
import type { acpRelayFloorsBySession } from '../process/acp-relay-turns'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { closeSharedServerLeaseSession } from './acp-shared-server-lease-session-open'
import { notifySharedServerExitListeners } from './acp-shared-server-process'
import type { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type { AcpSharedServerHandshake } from './acp-shared-server-start'
import type {
  AcpSharedServerConfig,
  AcpSharedServerHost,
  AcpSharedServerRelayedLaunch
} from './acp-shared-server-types'

const sessionIdOf = (p: unknown): string | null =>
  typeof p === 'object' &&
  p !== null &&
  'sessionId' in p &&
  typeof p.sessionId === 'string' &&
  p.sessionId
    ? p.sessionId
    : null

type KeepServer = AcpSharedServerHost & {
  readonly leases: Set<AcpSharedServerLease>
  close(error?: Error, forceQuitStop?: boolean): Promise<boolean>
}

export type AcpLeaseKeepOptions = {
  sessionId?: string
  kept?: AcpKeptSession
  workload?: string
  restored?: boolean
  claimedSessionId?: string
}

/** Relayed ACP shared server keep state: per-session floors, unclaimed/lost tracking, quit/hand-back. */
export class AcpSharedServerKeep extends PooledRelayKeep<AcpSharedServerLease> {
  readonly child: RelayedProviderChild
  readonly floors: ReturnType<typeof acpRelayFloorsBySession>
  readonly reattached: boolean
  readonly unclaimed = new Set<string>()
  readonly lost = new Set<string>()
  readonly keptSessions = new Map<string, AcpKeptSession>()
  readonly requestFloor: number
  readonly initialize: InitializeResponse | null
  readonly authMethodId: string | null
  private readonly chatKeyValue: string
  private readonly binding = new Set<string>()
  private readonly leaseBindings = new Map<AcpSharedServerLease, string>()
  private readonly chatUnregisters = new Map<AcpSharedServerLease, () => void>()
  protected readonly handBack: ProviderRelayHandBack = { idleStopMs: 60_000, forgettable: [] }

  constructor(
    private readonly server: KeepServer,
    peer: AcpJsonRpcPeer,
    router: AcpSharedServerSessionRouter,
    relayed: AcpSharedServerRelayedLaunch,
    private readonly closeTimeoutMs = 5_000
  ) {
    super()
    this.child = relayed.child
    this.floors = relayed.floors
    this.reattached = relayed.reattached
    this.chatKeyValue = relayed.chatKey
    relayed.setDurable(this.durable)
    this.wake(this.floors.triggerAck)
    const shared = acpKeptAgent(this.child)
    this.requestFloor = shared.requestFloor
    this.initialize = shared.initialize
    this.authMethodId = shared.authMethodId
    if (this.reattached) {
      const sids = acpKeptSessionIds(this.child)
      sids.forEach((sid) => acpKeptAgent(this.child, sid))
      for (const sid of sids) {
        const settleVia = (run: () => void): boolean => {
          const lease = router.leaseFor(sid)
          return lease ? (lease.deliverSettlement(run), true) : router.enqueueSettlement(sid, run)
        }
        const kept = new AcpKeptSession(
          { child: this.child, turns: this.floors.turnsFor(sid) },
          peer.calls,
          (method, params) => router.routeNotification(method, params),
          { sessionId: sid, settleVia }
        )
        this.keptSessions.set(sid, kept)
        this.unclaimed.add(sid)
      }
    }
    router.configureKeep({
      holdUnclaimed: (sid) => this.unclaimed.has(sid) || this.binding.has(sid),
      currentSeq: () => this.child.stdout.relayRecords.seq?.() ?? undefined,
      onNotification: (params) => {
        const sid = sessionIdOf(params)
        if (sid) {
          this.floors.turnsFor(sid).observeSessionUpdate(params)
        }
      },
      onDiscarded: (sid) => this.lose(sid)
    })
  }

  get agentExited(): boolean {
    return (this.child.exited ?? this.child.attachResult?.exit ?? null) !== null
  }
  get launchNote(): string | undefined {
    return this.child.attachResult?.launchNote
  }

  claimSession(sid: string): AcpKeptSession | null {
    const kept = this.keptSessions.get(sid)
    if (this.lost.has(sid) || !kept || !restorableAcpSession(acpKeptAgent(this.child, sid), sid)) {
      return null
    }
    this.unclaimed.delete(sid)
    this.keptSessions.delete(sid)
    this.binding.add(sid)
    return kept
  }

  onSessionBound = (sid: string): void => void this.binding.delete(sid)

  lose(sid: string): void {
    if (!this.unclaimed.delete(sid) && !this.keptSessions.has(sid)) {
      return
    }
    this.lost.add(sid)
    const kept = this.keptSessions.get(sid)
    this.keptSessions.delete(sid)
    kept?.rejectAdopted(new Error('agent_kept_running_unrestorable'))
    this.floors.dropSession(sid)
    void closeSharedServerLeaseSession(this.server, sid, this.closeTimeoutMs).catch(() => false)
  }

  onLeaseAttached(lease: AcpSharedServerLease, opts?: AcpLeaseKeepOptions): void {
    if (!opts?.sessionId) {
      return
    }
    this.endedChats.delete(opts.sessionId)
    this.unregister(lease)
    if (opts.claimedSessionId) {
      this.leaseBindings.set(lease, opts.claimedSessionId)
    }
    const restored = opts.restored === true
    this.chatUnregisters.set(
      lease,
      registerPooledProviderRelayChat(opts.sessionId, {
        reattached: () => restored && !lease.closed && !this.server.exited,
        keepable: () => !lease.closed && !this.server.exited && !this.toDaemon,
        detachForQuit: async () => (await this.detachForQuit(lease), true)
      })
    )
  }

  onLeaseReleased(lease: AcpSharedServerLease): void {
    this.unregister(lease)
    if (!lease.handedOff) {
      if (lease.startedSessionId) {
        this.floors.dropSession(lease.startedSessionId)
      }
      if (lease.chatSessionId && lease.leaseId) {
        this.partEnded(lease.chatSessionId, lease.leaseId)
      }
    }
  }

  finishHandOff(
    peer: AcpJsonRpcPeer,
    router: AcpSharedServerSessionRouter,
    exitListeners: Set<() => void>,
    onFreed: () => void
  ): void {
    peer.close(new AcpConnectionClosedError('ACP shared server handed off to daemon'))
    router.clear()
    this.server.leases.forEach((lease) => this.unregister(lease))
    this.server.leases.clear()
    notifySharedServerExitListeners(exitListeners)
    onFreed()
  }

  partEnded(sessionId: string, workload: string): void {
    this.endedChats.add(sessionId)
    void endProviderRelayPooledRunPart(sessionId, workload)
  }

  override unregister(lease: AcpSharedServerLease): void {
    const claimed = this.leaseBindings.get(lease)
    if (claimed) {
      this.leaseBindings.delete(lease)
      this.binding.delete(claimed)
    }
    this.chatUnregisters.get(lease)?.()
    this.chatUnregisters.delete(lease)
  }

  keepsUnopenedWork = (): boolean => this.unclaimed.size > 0 || this.floors.hasActive()
  protected leases = () => this.server.leases
  protected exited = () => this.server.exited
  protected chatKey = () => this.chatKeyValue
  protected stop = () => this.server.close(undefined, true)
  protected readOpenWork = (): Promise<Record<string, string[][]> | null> =>
    Promise.resolve(this.unclaimed.size > 0 ? null : {})
}

export function attachServerKeep(
  server: KeepServer,
  peer: AcpJsonRpcPeer,
  router: AcpSharedServerSessionRouter,
  config: AcpSharedServerConfig,
  handshake: AcpSharedServerHandshake,
  onHandedOff: (keep: AcpSharedServerKeep) => void
): AcpSharedServerKeep | undefined {
  if (!config.relay) {
    return undefined
  }
  const keep = new AcpSharedServerKeep(
    server,
    peer,
    router,
    config.relay,
    config.sessionCloseTimeoutMs
  )
  if (keep.reattached) {
    peer.calls.startAbove(keep.requestFloor)
    handshake.seed(keep.initialize, keep.authMethodId)
  }
  config.relay.child.once(RELAYED_CHILD_HANDED_OFF, () => onHandedOff(keep))
  return keep
}
