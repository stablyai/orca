import { loginSaves } from '../telemetry/claude-login-save'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { jsonProperty } from '#shared/json-stream/json-value-property'
import type { ProviderRelayAckFlags } from './relayed-provider-cut-keys'
import { ProviderRelayAckBatch } from './provider-relay-ack-batch'
import { ProviderRelayCompletion } from './provider-relay-completion'
import { ProviderRelayHostTracker } from './provider-relay-host-tracker'
import {
  isRelayChannelEvent,
  ProviderRelayLinePieces,
  type RelayChannelEvent
} from './provider-relay-line-pieces'
import { retryRelayAttach } from './provider-relay-attach-retry'
import { policyForDaemon } from './provider-relay-daemon-policy'
import {
  captureProviderRelayInventory,
  retainProviderRelay,
  settleProviderRelay
} from './provider-relay-ownership'
import type { ToolRelayFrontKept } from '../daemon/protocol/daemon-tool-relay-front-protocol'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDataEvent,
  ProviderRelayExit,
  ProviderRelayListResult,
  ProviderRelaySpawnResult,
  ProviderRelaySpawnSpec,
  ProviderRelayDetachPolicy,
  ProviderRelayKeepSpec
} from '../daemon/protocol/daemon-provider-relay-protocol'

const RELAY_REQUEST_TIMEOUT_MS = 10_000
/** A spawn waits on the agent's launch; the daemon itself bounds it, so this only catches a hung host. */
const RELAY_SPAWN_TIMEOUT_MS = 30_000

export type ProviderRelaySink = {
  /** Hand-off stops the data stream before the last ack and detach. */
  paused?: () => boolean
  line: (event: ProviderRelayDataEvent['event'], seq: number, line: string) => void
  exit: (exit: ProviderRelayExit) => void
  /** The daemon holds a lot of unacked output: ack everything received now. */
  ackWanted: (seq: number) => void
  /** The stream to the daemon dropped; the daemon detached this relay. */
  disconnected: (explicit: boolean) => void
  /** The daemon was stopped or replaced, and the agent with it: no `relayExit` will come. */
  hostStopped: () => void
  /** The owner released this binding, possibly replacing it. */
  unbound: () => void
}

/** One daemon client's relays: RPCs, and its event stream routed to the relay each event names. */
export class ProviderRelayChannel {
  private readonly sinks = new Map<string, ProviderRelaySink>()
  /** Pieces of one long line, joined per relay and attach until the piece without `more`. */
  readonly linePieces = new ProviderRelayLinePieces()
  private stopEvents: (() => void) | null = null
  private stopDisconnects: (() => void) | null = null
  private stopHellos: (() => void) | null = null

  private readonly acks: ProviderRelayAckBatch
  private readonly completion: ProviderRelayCompletion
  private readonly hosts: ProviderRelayHostTracker

  constructor(readonly client: DaemonClient) {
    this.acks = new ProviderRelayAckBatch(client)
    this.completion = new ProviderRelayCompletion(client, (id) => this.list(undefined, [id]))
    this.hosts = new ProviderRelayHostTracker(client)
  }

  get bound(): boolean {
    return this.sinks.size > 0
  }

  isBound(relayId: string): boolean {
    return this.sinks.has(relayId)
  }

  get daemonPid(): number | null {
    return this.hosts.daemonPid
  }

  get daemonInstance(): string | null {
    return this.client.getDaemonIdentity()?.launchNonce ?? null
  }

  bind(relayId: string, sink: ProviderRelaySink): () => void {
    const instance = this.hosts.bind(relayId)
    if (instance) {
      retainProviderRelay(instance, relayId)
    }
    this.listen()
    this.sinks.get(relayId)?.unbound()
    this.completion.forget(relayId)
    this.linePieces.forget(relayId)
    this.sinks.set(relayId, sink)
    return () => {
      if (this.sinks.get(relayId) === sink) {
        this.release(relayId)
      }
    }
  }

  /** Forgets an attach nobody took (it failed, or its agent had ended): its child and held output
   *  are no longer reachable from here. */
  release(relayId: string): void {
    const sink = this.sinks.get(relayId)
    this.sinks.delete(relayId)
    this.hosts.release(relayId)
    this.linePieces.forget(relayId)
    sink?.unbound()
    if (this.sinks.size === 0) {
      this.stopListening()
    }
    this.completion.released(relayId)
  }

  private daemonPolicy(policy: ProviderRelayDetachPolicy): ProviderRelayDetachPolicy {
    return policyForDaemon(policy, this.client.getDaemonIdentity?.())
  }

  spawn(
    spec: ProviderRelaySpawnSpec,
    chatKey: string,
    policy: ProviderRelayDetachPolicy,
    agent: string,
    keep?: ProviderRelayKeepSpec,
    /** The agent's tool grants, for a daemon start whose front its tools were given. */
    toolGrants?: ToolRelayFrontKept
  ): Promise<ProviderRelaySpawnResult> {
    return spec.spawnFence && spec.spawnFence.instance !== this.daemonInstance
      ? Promise.resolve({ refused: 'unavailable' })
      : this.client.request(
          'relaySpawn',
          {
            spec,
            chatKey,
            agent,
            policy: this.daemonPolicy(policy),
            ...(keep ? { keep } : {}),
            ...(toolGrants ? { toolGrants } : {})
          },
          RELAY_SPAWN_TIMEOUT_MS
        )
  }

  attach(
    relayId: string,
    fromSeq: number,
    policy: ProviderRelayDetachPolicy,
    /** Ask for the kept lines; only a reattach at launch reads them. */
    kept = false
  ): Promise<ProviderRelayAttachResult> {
    const sink = this.sinks.get(relayId)
    return this.completion.attach(
      relayId,
      () => sink !== undefined && this.sinks.get(relayId) === sink,
      // An older daemon ignores the ID and sends untagged pieces, which join as before.
      () =>
        this.linePieces.attach(relayId, (attachmentId) =>
          this.client.request(
            'relayAttach',
            {
              relayId,
              fromSeq,
              policy: this.daemonPolicy(policy),
              ...(kept ? { kept } : {}),
              attachmentId
            },
            RELAY_REQUEST_TIMEOUT_MS
          )
        )
    )
  }

  async reattach(
    relayId: string,
    fromSeq: () => number,
    policy: () => ProviderRelayDetachPolicy,
    /** Hand-off and transport: false gives up the attach and a removed relay's real exit. */
    current: () => boolean,
    /** A quit stops further dispatches but keeps a removed relay's real exit for the child. */
    quitting?: () => boolean
  ): Promise<{ fromSeq: number; result: ProviderRelayAttachResult } | null> {
    const daemonPid = this.daemonPid
    await this.client.ensureConnected()
    return retryRelayAttach({
      current: () => current() && !quitting?.(),
      sameHost: () => this.daemonPid === daemonPid,
      fromSeq,
      attach: (cursor) => this.attach(relayId, cursor, policy()),
      tagged: () => this.linePieces.echoes(relayId),
      removed: () => this.deliverStaleExit(relayId, current)
    })
  }

  /** A superseded attach's dropped exit, once the newer attach finds the relay removed; as route()
   *  does, a sink paused for hand-off (or on a newer transport) is not given it. */
  private async deliverStaleExit(relayId: string, current: () => boolean): Promise<boolean> {
    const exit = await this.linePieces.waitForStaleExit(relayId)
    const sink = this.sinks.get(relayId)
    void (exit && sink && this.completion.exit(relayId))
    const deliver = exit && sink && !sink.paused?.() && current() ? { exit, sink } : null
    deliver?.sink.exit(deliver.exit)
    return deliver !== null
  }

  async captureBeforeDelete(relayId: string): Promise<void> {
    // Old daemons see a harmless empty write. Missing proof never blocks a voluntary close.
    await this.client
      .request('relayWrite', { relayId, data: '', captureBeforeDelete: true }, 250)
      .catch(() => {})
  }

  write(relayId: string, data: string): Promise<unknown> {
    // A slow daemon still writes this line; failing the write here breaks a healthy agent's input.
    // Wait for the reply, and let a lost connection fail it. The daemon does not retry on timeout.
    return this.client.request('relayWrite', { relayId, data }, null)
  }

  /** Batched with this connection's other acks due at the same time. */
  ack(
    relayId: string,
    seq: number,
    keepFrom?: number,
    flags: ProviderRelayAckFlags = {},
    signal?: AbortSignal
  ): Promise<unknown> {
    const payload = { relayId, seq, ...(keepFrom === undefined ? {} : { keepFrom }), ...flags }
    return this.completion.ack(relayId, () => this.acks.ack(payload, signal))
  }

  /** Runs `run` on this connection's shared ack tick; the returned function takes it back. */
  scheduleAck(run: () => void): () => void {
    return this.acks.schedule(run)
  }

  async close(relayId: string, grace?: 'brief'): Promise<unknown> {
    const instance = this.client.getDaemonIdentity()?.launchNonce
    const reply = await this.client.request(
      'relayClose',
      { relayId, grace, waitForLogin: true },
      RELAY_SPAWN_TIMEOUT_MS
    )
    if (
      instance &&
      jsonProperty(reply, 'closed') === true &&
      this.client.getDaemonIdentity()?.launchNonce === instance
    ) {
      settleProviderRelay(instance, relayId)
    }
    return reply
  }

  /** Older relay daemons ignore `policy`; the agent then simply keeps running until it ends. */
  detach(relayId: string, policy?: ProviderRelayDetachPolicy): Promise<unknown> {
    return this.client.request(
      'relayDetach',
      policy ? { relayId, policy: this.daemonPolicy(policy) } : { relayId },
      RELAY_REQUEST_TIMEOUT_MS
    )
  }

  /** `relayIds` asks for those relays alone; a daemon from before the filter lists all of them. */
  async list(
    timeoutMs = RELAY_REQUEST_TIMEOUT_MS,
    relayIds?: readonly string[]
  ): Promise<ProviderRelayListResult> {
    const instance = this.client.getDaemonIdentity()?.launchNonce
    const settle = !relayIds && instance ? captureProviderRelayInventory(instance) : null
    const reply = await this.client.request<ProviderRelayListResult>(
      'relayList',
      { relayIds, saves: loginSaves.track ? true : undefined },
      timeoutMs
    )
    if (
      settle &&
      reply.daemonInstance === instance &&
      this.client.getDaemonIdentity()?.launchNonce === instance
    ) {
      settle(new Set(reply.relays.map(({ relayId }) => relayId)))
    }
    if (loginSaves.track && Array.isArray(reply.loginSaves)) {
      for (const result of reply.loginSaves) {
        loginSaves.track({ ...result, placement: 'relayed' })
      }
    }
    return reply
  }

  /** Those chats' relays alone; a daemon from before the filter lists all of them. */
  listChats(
    chatKeys: readonly string[],
    timeoutMs = RELAY_REQUEST_TIMEOUT_MS
  ): Promise<ProviderRelayListResult> {
    return this.client.request('relayList', { chatKeys }, timeoutMs)
  }

  private listen(): void {
    if (this.stopEvents) {
      return
    }
    this.stopEvents = this.client.onEvent((raw) => {
      if (isRelayChannelEvent(raw)) {
        this.route(raw)
      }
    })
    this.stopDisconnects = this.client.onConnectionClosed((explicit) => {
      this.completion.disconnect()
      this.linePieces.clear()
      for (const sink of this.sinks.values()) {
        sink.disconnected(explicit)
      }
    })
    this.stopHellos = this.hosts.watch(this.sinks)
  }

  hostStopped = (): void => this.sinks.forEach((sink) => sink.hostStopped())

  private stopListening(): void {
    this.stopEvents?.()
    this.stopDisconnects?.()
    this.stopHellos?.()
    this.stopEvents = null
    this.stopDisconnects = null
    this.stopHellos = null
  }

  private route(event: RelayChannelEvent): void {
    // A superseded attach's event: the current one replays its lines and is sent the exit again
    // (or, once the relay is removed, finds it gone and gets the kept stale exit).
    if (!this.linePieces.admit(event)) {
      return
    }
    const sink = this.sinks.get(event.sessionId)
    if (sink && event.event === 'relayExit') {
      this.completion.exit(event.sessionId)
    }
    if (!sink || sink.paused?.()) {
      return
    }
    if (event.event === 'relayExit') {
      sink.exit(event.payload)
      return
    }
    if (event.event === 'relayAckWanted') {
      const seq = jsonProperty(event.payload, 'seq')
      sink.ackWanted(typeof seq === 'number' ? seq : 0)
      return
    }
    const line = this.linePieces.take(event.sessionId, event.payload)
    if (line !== null) {
      sink.line(event.event, event.payload.seq, line)
    }
  }
}

const channels = new WeakMap<DaemonClient, ProviderRelayChannel>()

/** Some relay is bound on this client's channel: an attached agent reads through it. */
export function providerRelayChannelBound(client: DaemonClient, relayId?: string): boolean {
  const channel = channels.get(client)
  return relayId === undefined ? channel?.bound === true : channel?.isBound(relayId) === true
}

export function providerRelayChannel(client: DaemonClient): ProviderRelayChannel {
  const channel = channels.get(client) ?? new ProviderRelayChannel(client)
  channels.set(client, channel)
  return channel
}
