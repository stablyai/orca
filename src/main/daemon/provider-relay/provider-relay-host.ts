import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  type ProviderRelayAttachResult,
  type ProviderRelayCreditResult,
  type ProviderRelayListResult,
  type ProviderRelaySpawnResult,
  type ProviderRelaySpawnSpec,
  TOOL_RELAY_FRONT_REQUIREMENT
} from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelay } from './provider-relay'
import type { RelayHostOptions } from './provider-relay-options'
import { readProviderRelayAckOptions, type ProviderRelayAckFlagsInput } from './provider-relay-cut'
import { ProviderRelayDetachedCap } from './provider-relay-detached-cap'
import { ProviderRelayEndedRetention } from './provider-relay-ended-retention'
import type { ProviderRelayStream } from './provider-relay-attachment'
import { waitAtMost } from './provider-relay-bounded-wait'
import { DaemonToolRelayFront } from '../tool-relay-front/daemon-tool-relay-front'
import { readProviderRelayDetachPolicy } from './provider-relay-idle-stop'
import { validProviderRelaySpawnSpec } from './provider-relay-spawn-spec'
import {
  prepareProviderRelayDirectory,
  type ProviderRelayDirectory as Prepared
} from './provider-relay-directory'
import { readRelayCreditGrant, readRelayFlowAttachOptions } from './relay-delivery-window'

const MAX_CHAT_KEY_CHARS = 1024
/** Relay cleanup is disk work; shutdown waits for it only this long. */
const DISPOSE_WAIT_MS = 3000

/** Agents this daemon owns for chats; nothing here runs until a client's first `relaySpawn`. */
export class ProviderRelayHost {
  private readonly relays = new Map<string, ProviderRelay>()
  private readonly retention = new ProviderRelayEndedRetention<ProviderRelay>((relay) => {
    if (!relay.live) {
      this.remove(relay)
    }
  })
  private readonly cap = new ProviderRelayDetachedCap((event, details) =>
    this.options.log(event, details)
  )
  private readonly platform: NodeJS.Platform
  private ready: Promise<Prepared> | null = null
  private disposed = false
  private disposing: Promise<void> | null = null
  /** The loopback address this start holds for the agents it keeps; null where none relays. */
  readonly toolRelayFront: DaemonToolRelayFront | null

  constructor(private readonly options: RelayHostOptions) {
    this.platform = options.platform ?? process.platform
    this.toolRelayFront =
      this.supported && options.toolRelayFront && options.daemonInstance
        ? new DaemonToolRelayFront(options.daemonInstance)
        : null
    if (this.toolRelayFront) {
      this.toolRelayFront.onSettled = () => options.onLiveCountChanged()
    }
  }

  /** No live agent, and no call or kept grant at the front; asked last, once otherwise idle. */
  idle(): boolean {
    return this.liveCount === 0 && this.toolRelayFront?.busy() !== true
  }

  get daemonInstance(): string | null {
    return this.options.daemonInstance ?? null
  }

  /** Windows keeps today's launch until a Job Object ties agents to this daemon's life. */
  get supported(): boolean {
    return this.platform !== 'win32'
  }

  /** Running agents plus ended ones whose output no client has acked yet (bounded by expiry). */
  get liveCount(): number {
    return this.relays.size
  }

  get runningCount(): number {
    return [...this.relays.values()].filter((relay) => relay.live).length
  }

  async spawn(
    spec: ProviderRelaySpawnSpec | undefined,
    chatKey: unknown,
    policy?: unknown,
    agent?: unknown,
    keep?: unknown,
    /** The agent's tool grants, held in memory for its relay's life (only with a front). */
    toolGrants?: unknown
  ): Promise<ProviderRelaySpawnResult> {
    if (!this.supported || this.disposed || !this.options.acceptsWork()) {
      return { refused: 'unavailable' }
    }
    if (
      !validProviderRelaySpawnSpec(spec) ||
      typeof chatKey !== 'string' ||
      chatKey.length > MAX_CHAT_KEY_CHARS
    ) {
      throw new Error('Invalid relay launch')
    }
    const { directory, spawn, reaper } = await this.prepare()
    if (this.disposed || !this.options.acceptsWork()) {
      return { refused: 'unavailable' }
    }
    const relayId = `r-${process.pid}-${randomUUID()}`
    const managed = spawn(
      { command: spec.command, args: spec.args, cwd: spec.cwd, env: spec.env },
      {
        site: 'daemon-provider-relay',
        allowHost: false,
        platform: this.platform,
        inheritedEnv: {},
        ownerExecutable: spec.ownerExecutable
      }
    )
    const failure: { error: (Error & { code?: unknown }) | null } = { error: null }
    managed.child.on('error', (error: Error & { code?: unknown }) => void (failure.error ??= error))
    const relay = new ProviderRelay({
      relayId,
      chatKey,
      agent: typeof agent === 'string' && agent.length <= MAX_CHAT_KEY_CHARS ? agent : null,
      managed,
      // A command the agent moved to its own process group must not outlive a close.
      tree: reaper(managed.child, {
        site: 'daemon-provider-relay-close',
        exited: () => managed.rootVerdict === 'exited',
        supervised: managed.supervised
      }),
      spoolPath: join(directory, `${relayId}.ndjson`),
      log: this.options.log,
      onSettled: () => {
        if (!relay.live) {
          this.toolRelayFront?.forgetKept(relayId)
        }
        this.removeIfFinished(relay)
        this.expireWhenAbandoned(relay)
        this.cap.forget(relay)
        this.options.onLiveCountChanged()
      },
      onDetached: () => {
        this.expireWhenAbandoned(relay)
        this.cap.detached(relay)
      },
      onIdleUnread: () => this.cap.idleUnread(relay)
    })
    // Held once its relay formed, before any I/O, so it goes with that relay and nothing outlives it.
    this.toolRelayFront?.kept.keep(relayId, chatKey, toolGrants)
    relay.idleStopPolicy.configure(readProviderRelayDetachPolicy(policy))
    relay.pending.kept.configure(keep)
    this.relays.set(relayId, relay)
    await managed.child.ready?.catch(() => {})
    // Shutdown during the launch closes this agent; the caller must not be told it runs.
    if (this.disposed || !this.options.acceptsWork()) {
      this.remove(relay)
      return { refused: 'unavailable' }
    }
    const pid = managed.child.pid
    if (pid === undefined) {
      this.remove(relay)
      const { error } = failure
      return {
        spawnError: {
          code: typeof error?.code === 'string' ? error.code : 'UNKNOWN',
          message: error?.message ?? 'Provider launch failed'
        }
      }
    }
    this.options.log('relay-spawned', { relayId, pid })
    this.cap.spawned(relay)
    return { relayId, pid }
  }

  /** A second attach takes the relay over; the earlier stream simply stops receiving it. */
  async attach(
    clientId: string,
    stream: ProviderRelayStream,
    relayId: unknown,
    fromSeq: unknown,
    options?: {
      policy?: unknown
      kept?: unknown
      attachmentId?: unknown
      initialCreditBytes?: unknown
    }
  ): Promise<ProviderRelayAttachResult> {
    const flow = readRelayFlowAttachOptions(
      options?.attachmentId,
      options?.initialCreditBytes,
      this.options.flowControl === true
    )
    const relay = this.requireRelay(relayId)
    relay.idleStopPolicy.configure(readProviderRelayDetachPolicy(options?.policy))
    relay.pending.kept.sendOnAttach = options?.kept === true
    try {
      const attached = await relay.attach(
        clientId,
        stream,
        typeof fromSeq === 'number' ? fromSeq : 0,
        flow
      )
      if (relay.attachedClientId !== null) {
        this.cap.forget(relay)
      }
      return attached
    } finally {
      this.removeIfFinished(relay)
    }
  }

  credit(clientId: string, payload: Record<string, unknown>): ProviderRelayCreditResult {
    const grant = readRelayCreditGrant(
      payload.attachmentId,
      payload.grantId,
      payload.creditBytes,
      this.options.flowControl === true
    )
    const relay = typeof payload.relayId === 'string' ? this.relays.get(payload.relayId) : undefined
    return relay?.credit(clientId, grant) ?? { applied: false, availableBytes: 0, lastGrantId: 0 }
  }

  write(clientId: string, relayId: unknown, data: unknown): void {
    if (typeof data !== 'string') {
      throw new Error('Invalid relay write')
    }
    this.requireAttached(clientId, relayId).write(data)
  }

  ack(
    clientId: string,
    relayId: unknown,
    seq: unknown,
    keepFrom?: unknown,
    flags?: ProviderRelayAckFlagsInput
  ): { ackedThrough: number; truncatedThrough: number } {
    const relay = this.requireAttached(clientId, relayId)
    const acked = relay.ack(
      typeof seq === 'number' ? seq : 0,
      typeof keepFrom === 'number' ? keepFrom : undefined,
      readProviderRelayAckOptions(flags)
    )
    this.removeIfFinished(relay)
    return acked
  }

  /** A closed chat wants nothing more from its agent, so the ended relay goes with its spool. */
  async close(relayId: unknown, grace: unknown): Promise<void> {
    const relay = this.requireRelay(relayId)
    await relay.close(grace === 'brief' ? 'brief' : undefined)
    if (!relay.live) {
      this.remove(relay)
    }
  }

  async detach(clientId: string, relayId: unknown, policy?: unknown): Promise<void> {
    await this.requireRelay(relayId).detach(clientId, readProviderRelayDetachPolicy(policy))
  }

  /** `named`: those relays alone (skipping gone ones), so a few chats' check costs a few rows. */
  list(named?: readonly string[]): ProviderRelayListResult {
    const list = named
      ? named.flatMap((id) => this.relays.get(id) ?? [])
      : [...this.relays.values()]
    return {
      relays: list.map((r) =>
        this.toolRelayFront?.kept.holds(r.relayId)
          ? { ...r.info(), toolGrants: true, requires: [TOOL_RELAY_FRONT_REQUIREMENT] }
          : r.info()
      )
    }
  }

  /** Every caller waits for the same cleanup, so a second shutdown path can't overtake the first. */
  dispose(): Promise<void> {
    return (this.disposing ??= this.disposeOnce())
  }

  private async disposeOnce(): Promise<void> {
    this.disposed = true
    this.toolRelayFront?.dispose()
    this.cap.stop()
    this.retention.dispose()
    const relays = [...this.relays.values()]
    this.relays.clear()
    await waitAtMost(Promise.all(relays.map((relay) => relay.dispose())), DISPOSE_WAIT_MS)
  }

  private requireRelay(relayId: unknown): ProviderRelay {
    const relay = typeof relayId === 'string' ? this.relays.get(relayId) : undefined
    if (!relay) {
      throw new Error('Relay not found')
    }
    return relay
  }

  private requireAttached(clientId: string, relayId: unknown): ProviderRelay {
    const relay = this.requireRelay(relayId)
    if (relay.attachedClientId !== clientId) {
      throw new Error('Relay not attached to this client')
    }
    return relay
  }

  private removeIfFinished(relay: ProviderRelay): void {
    if (relay.finished) {
      this.remove(relay)
    }
  }

  private remove(relay: ProviderRelay): void {
    this.retention.clear(relay)
    this.toolRelayFront?.forgetKept(relay.relayId)
    if (this.relays.get(relay.relayId) === relay) {
      this.relays.delete(relay.relayId)
      void relay.dispose()
      this.options.onLiveCountChanged()
    }
  }

  private expireWhenAbandoned(relay: ProviderRelay): void {
    if (this.relays.get(relay.relayId) === relay) {
      this.retention.schedule(relay)
    }
  }

  private prepare(): Promise<Prepared> {
    this.ready ??= prepareProviderRelayDirectory(this.options.runtimeDir).catch(
      (error: unknown) => {
        this.ready = null
        throw error
      }
    )
    return this.ready
  }
}
