import { providerOutcomeLost } from '../../provider-process/provider-process-exit-status'
import { registerPooledProviderRelayChat } from '../../provider-relay/app-provider-relays'
import type { ProviderRelayHandBack } from '../../provider-relay/provider-relay-detach-policy-for'
import { forgetListedProviderRelayChat } from '../../provider-relay/provider-relay-launch-inventory'
import { endProviderRelayPooledRunPart } from '../../provider-relay/provider-relay-placed-records'
import { PooledRelayKeep } from '../../provider-relay/provider-relay-pooled-keep'
import { RELAYED_CHILD_HANDED_OFF } from '../../provider-relay/relayed-provider-child'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import {
  acpKeptAgent,
  acpKeptSessionIds,
  restorableAcpSession
} from '../process/acp-kept-agent-state'
import { AcpKeptSession } from '../process/acp-kept-session'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { closeSharedServerLeaseSession } from './acp-shared-server-lease-session-open'
import { notifySharedServerExitListeners } from './acp-shared-server-process'
import type { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type { AcpSharedServerHandshake } from './acp-shared-server-handshake'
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
  readonly unclaimed = new Set<string>()
  readonly lost = new Set<string>()
  readonly keptSessions = new Map<string, AcpKeptSession>()
  readonly requestFloor: number
  readonly initialize: InitializeResponse | null
  readonly authMethodId: string | null
  private readonly binding = new Map<string, AcpKeptSession>()
  private readonly leaseBindings = new Map<AcpSharedServerLease, string>()
  private readonly chatUnregisters = new Map<AcpSharedServerLease, () => void>()
  private readonly closingSessions = new Map<string, Promise<boolean>>()
  private readonly pendingClose = new Set<string>()
  private exitUnproven: boolean | null = null
  protected readonly handBack: ProviderRelayHandBack = { idleStopMs: 60_000, forgettable: [] }

  constructor(
    private readonly server: KeepServer,
    peer: AcpJsonRpcPeer,
    router: AcpSharedServerSessionRouter,
    private readonly relayed: AcpSharedServerRelayedLaunch,
    private readonly closeTimeoutMs = 5_000
  ) {
    super()
    relayed.setDurable(this.durable)
    this.wake(relayed.floors.triggerAck)
    const shared = acpKeptAgent(relayed.child)
    this.requestFloor = shared.requestFloor
    this.initialize = shared.initialize
    this.authMethodId = shared.authMethodId
    if (relayed.reattached) {
      const sids = acpKeptSessionIds(relayed.child)
      sids.forEach((sid) => acpKeptAgent(relayed.child, sid))
      for (const sid of sids) {
        const settleVia = (run: () => void): boolean => {
          const lease = router.leaseFor(sid)
          return lease ? (lease.deliverSettlement(run), true) : router.enqueueSettlement(sid, run)
        }
        this.keptSessions.set(
          sid,
          new AcpKeptSession(
            { child: relayed.child, turns: relayed.floors.turnsFor(sid) },
            peer.calls,
            (method, params) => router.routeNotification(method, params),
            { sessionId: sid, settleVia }
          )
        )
        this.unclaimed.add(sid)
      }
    }
    router.configureKeep({
      holdUnclaimed: (sid) => this.unclaimed.has(sid) || this.binding.has(sid),
      currentSeq: () => relayed.child.stdout.relayRecords.seq?.() ?? undefined,
      onNotification: (params) => {
        const sid = sessionIdOf(params)
        if (sid) {
          relayed.floors.turnsFor(sid).observeSessionUpdate(params)
        }
      },
      onDiscarded: (sid) => this.lose(sid)
    })
  }

  get child() {
    return this.relayed.child
  }
  get floors() {
    return this.relayed.floors
  }
  get reattached() {
    return this.relayed.reattached
  }
  get agentExited(): boolean {
    return (this.child.exited ?? this.child.attachResult?.exit ?? null) !== null
  }
  get launchNote(): string | undefined {
    return this.child.attachResult?.launchNote
  }
  get isHandedOff(): boolean {
    return this.handedOff
  }

  claimSession(sid: string): AcpKeptSession | null {
    const kept = this.keptSessions.get(sid)
    if (this.lost.has(sid) || !kept || !restorableAcpSession(acpKeptAgent(this.child, sid), sid)) {
      return null
    }
    this.unclaimed.delete(sid)
    this.keptSessions.delete(sid)
    this.binding.set(sid, kept)
    return kept
  }

  onSessionBound(sid: string): void {
    this.binding.delete(sid)
    if (this.lost.has(sid)) {
      throw new Error('agent_kept_running_unrestorable')
    }
  }

  lose(sid: string): void {
    void this.loseSession(sid)
  }

  loseSession(sid: string): Promise<boolean> {
    const active = this.closingSessions.get(sid)
    if (active) {
      return active
    }
    const tracked =
      this.unclaimed.has(sid) ||
      this.keptSessions.has(sid) ||
      this.binding.has(sid) ||
      this.pendingClose.has(sid)
    if (!tracked) {
      return Promise.resolve(true)
    }
    this.lost.add(sid)
    this.pendingClose.add(sid)
    const kept = this.keptSessions.get(sid) ?? this.binding.get(sid)
    this.leaseBindings.forEach((claimed, lease) => claimed === sid && lease.dropClaimedSession(sid))
    kept?.rejectAdopted(new Error('agent_kept_running_unrestorable'))
    const done = closeSharedServerLeaseSession(this.server, sid, this.closeTimeoutMs)
      .catch(() => false)
      .then((closed) => {
        if (closed || this.server.exited) {
          this.unclaimed.delete(sid)
          this.keptSessions.delete(sid)
          this.binding.delete(sid)
          this.pendingClose.delete(sid)
          this.floors.dropSession(sid)
          return true
        }
        this.server.drain()
        return false
      })
      .finally(() => {
        if (this.closingSessions.get(sid) === done) {
          this.closingSessions.delete(sid)
        }
      })
    this.closingSessions.set(sid, done)
    return done
  }

  onLeaseAttached(lease: AcpSharedServerLease, opts?: AcpLeaseKeepOptions): void {
    if (opts?.claimedSessionId) {
      this.leaseBindings.set(lease, opts.claimedSessionId)
    }
    if (!opts?.sessionId) {
      return
    }
    this.endedChats.delete(opts.sessionId)
    this.unregister(lease, false)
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
    const claimed = this.leaseBindings.get(lease)
    this.unregister(lease)
    if (lease.handedOff) {
      return
    }
    const sid = lease.startedSessionId ?? claimed
    if (sid) {
      this.floors.dropSession(sid)
    }
    if (!lease.startedSessionId && claimed) {
      lease.kept?.rejectAdopted(new Error('agent_kept_running_unrestorable'))
    }
    if (lease.chatSessionId && lease.leaseId) {
      this.partEnded(lease.chatSessionId, lease.leaseId)
    }
    if (this.server.exited && !this.keepsUnopenedWork()) {
      void this.child.settle().catch(() => {})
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

  exited(error: Error): void {
    this.exitUnproven = providerOutcomeLost(error) || this.toDaemon || this.child.handedOff
  }

  partEnded(sessionId: string, workload: string): void {
    if (this.exitUnproven === true) {
      return
    }
    this.endedChats.add(sessionId)
    forgetListedProviderRelayChat(sessionId)
    void endProviderRelayPooledRunPart(sessionId, workload)
  }

  override unregister(lease: AcpSharedServerLease, clearBinding = true): void {
    if (clearBinding) {
      const claimed = this.leaseBindings.get(lease)
      if (claimed) {
        this.leaseBindings.delete(lease)
        this.binding.delete(claimed)
      }
    }
    this.chatUnregisters.get(lease)?.()
    this.chatUnregisters.delete(lease)
  }

  keepsUnopenedWork = (): boolean =>
    this.unclaimed.size > 0 ||
    (!this.server.exited && this.pendingClose.size > 0) ||
    this.floors.hasActive()
  protected leases = () => this.server.leases
  protected isExited = () => this.server.exited
  protected chatKey = () => this.relayed.chatKey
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
