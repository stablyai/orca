import { errorMessage } from '#shared/errors/error-message'
import { listedProviderRelayInfo, ProviderRelayChatIndex } from './provider-relay-chat-index'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type * as protocol from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelayError } from '../protocol/provider-relay-error'
import { ProviderRelay } from './provider-relay'
import type { ProviderRelayOptions } from './provider-relay-options'
import {
  closeAndLogProviderRelay,
  closeExpiredProviderRelay,
  countProviderRelayStates
} from './provider-relay-close-state'
import { ProviderRelayDetachedCap } from './provider-relay-detached-cap'
import { ProviderRelayEndedRetention } from './provider-relay-ended-retention'
import type { ProviderRelayStream } from './provider-relay-attachment'
import { DaemonToolRelayFront } from '../tool-relay-front/daemon-tool-relay-front'
import { readProviderRelayDetachPolicy } from './provider-relay-idle-stop'
import * as spawnSpec from './provider-relay-spawn-spec'
import { observeProviderRelaySpawn } from './provider-relay-spawn-outcome'
import * as directory from './provider-relay-directory'
import { ProviderRelayWindowsJobs } from './provider-relay-windows-jobs'
import { readProviderRelayAckFlags } from './provider-relay-ack-flags'
import { providerRelayProcessOptions } from './provider-relay-process-options'

const MAX_CHAT_KEY_CHARS = 1024
/** Relay cleanup is disk work; shutdown waits for it only this long. */
const DISPOSE_WAIT_MS = 3000

type RelayHostOptions = {
  /** `<daemon runtime dir>`; spools and the ownership journal live under its `chat-relay/`. */
  runtimeDir: string
  appVersion: string | null
  entryPath: string | null
  /** Echoed in spawn and list replies so a client knows which daemon start holds an agent. */
  daemonInstance?: string | null
  /** Holds a tool relay front (only where the relay protocol is advertised). */
  toolRelayFront?: boolean
  platform?: NodeJS.Platform
  prepareDirectory?: (runtimeDir: string) => Promise<directory.ProviderRelayDirectory>
  acceptsWork: () => boolean
  onLiveCountChanged: () => void
  log: (event: string, details?: Record<string, unknown>) => void
}

/** Agents this daemon owns for chats; nothing here runs until a client's first `relaySpawn`. */
export class ProviderRelayHost {
  private readonly spawnFence = new spawnSpec.ProviderRelaySpawnFence()
  private readonly relays = new Map<string, ProviderRelay>()
  private readonly byChat = new ProviderRelayChatIndex<ProviderRelay>()
  private readonly expiring = new Set<ProviderRelay>()
  private readonly retention = new ProviderRelayEndedRetention<ProviderRelay>((relay) =>
    this.expireEndedRelay(relay)
  )
  private readonly cap = new ProviderRelayDetachedCap((event, details) =>
    this.options.log(event, details)
  )
  private readonly platform: NodeJS.Platform
  readonly windowsJobs: ProviderRelayWindowsJobs
  /** Windows relays only where a kill-on-close job can tie each agent's tree to this daemon. */
  readonly supported: boolean
  private ready: Promise<directory.ProviderRelayDirectory> | null = null
  private disposed = false
  private disposing: Promise<void> | null = null
  /** The loopback address this start holds for the agents it keeps; null where none relays. */
  readonly toolRelayFront: DaemonToolRelayFront | null

  constructor(private readonly options: RelayHostOptions) {
    this.platform = options.platform ?? process.platform
    this.windowsJobs = new ProviderRelayWindowsJobs(this.platform, this.relays, () =>
      this.toolRelayFront?.refuseNewAgents()
    )
    this.supported = this.windowsJobs.supported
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

  /** Running agents plus ended ones whose output no client has acked yet (bounded by expiry). */
  get liveCount(): number {
    return this.relays.size
  }

  sessionCounts(): { liveRelays: number; runningRelays: number; outstandingRelays: number } {
    return countProviderRelayStates(this.relays)
  }

  async spawn(
    spec: protocol.ProviderRelaySpawnSpec | undefined,
    chatKey: unknown,
    policy?: unknown,
    agent?: unknown,
    keep?: unknown,
    /** The agent's tool grants, held in memory for its relay's life (only with a front). */
    toolGrants?: unknown,
    useOwnerScope = true,
    signal?: AbortSignal
  ): Promise<protocol.ProviderRelaySpawnResult> {
    const acceptsWork = () => !this.disposed && !signal?.aborted && this.options.acceptsWork()
    const unavailable = () =>
      spawnSpec.refuseBeforeProviderSpawn(
        spec,
        this.daemonInstance,
        this.spawnFence,
        this.disposed || this.byChat.some(chatKey, (r) => r.live || !r.closeState.settled)
      )
    // Asked first: a daemon that stopped taking work still holds the chat's agent, and `unavailable`
    // would let the app start one of its own beside it.
    const held = () => spec?.exclusive === true && this.byChat.some(chatKey, (r) => r.live)
    if (!held() && (!this.supported || !acceptsWork())) {
      return unavailable()
    }
    if (
      !spawnSpec.validProviderRelaySpawnSpec(spec) ||
      typeof chatKey !== 'string' ||
      chatKey.length > MAX_CHAT_KEY_CHARS
    ) {
      throw new Error('Invalid relay launch')
    }
    const { directory, spawn, reaper } = await this.prepare()
    // Asked again with nothing awaited before this relay registers below, so of two spawns racing
    // for one chat the second always sees the first, even one whose agent has not started yet.
    if (held() || !acceptsWork() || !this.spawnFence.admits(spec.spawnFence, this.daemonInstance)) {
      return held() ? { refused: 'chat-running' } : unavailable()
    }
    const job = this.windowsJobs.create()
    if (job === 'unavailable') {
      return unavailable()
    }
    const relayId = `r-${process.pid}-${randomUUID()}`
    const managed = spawn(
      { command: spec.command, args: spec.args, cwd: spec.cwd, env: spec.env },
      {
        site: 'daemon-provider-relay',
        allowHost: false,
        platform: this.platform,
        inheritedEnv: {},
        ownerExecutable: spec.ownerExecutable,
        useOwnerScope,
        ...providerRelayProcessOptions(this.platform),
        ...(job ? { spawnImpl: job.spawn } : {})
      }
    )
    const finishSpawn = observeProviderRelaySpawn(managed, () => this.windowsJobs.owns(relayId))
    const makeTree = () =>
      reaper(managed.child, {
        site: 'daemon-provider-relay-close',
        exited: () => managed.rootVerdict === 'exited',
        supervised: managed.supervised,
        windowsRootExit: managed.exitPromise,
        captureBeforeEof: agent === 'codex-app-server',
        ...this.windowsJobs.adopt(relayId, job, managed, this.options.log),
        log: (event, details) => this.options.log(event, { relayId, ...details })
      })
    const relayOptions: ProviderRelayOptions = {
      relayId,
      chatKey,
      agent: typeof agent === 'string' && agent.length <= MAX_CHAT_KEY_CHARS ? agent : null,
      managed,
      // A command the agent moved to its own process group must not outlive a close.
      ...(job ? {} : { tree: makeTree() }),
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
    }
    const relay = new ProviderRelay(relayOptions)
    // Held once its relay formed, before any I/O, so it goes with that relay and nothing outlives it.
    this.toolRelayFront?.kept.keep(relayId, chatKey, toolGrants)
    relay.idleStopPolicy.configure(readProviderRelayDetachPolicy(policy))
    relay.pending.kept.configure(keep)
    this.relays.set(relayId, this.byChat.add(relay))
    let rootCreated = false
    if (job) {
      job.onRootCreated = () => {
        rootCreated = true
        relayOptions.tree = makeTree()
        this.windowsJobs.bindRelay(relayId, relay)
      }
    } else {
      this.windowsJobs.bindRelay(relayId, relay)
    }
    const hasCancelStart = typeof managed.child.cancelStart === 'function'
    if (spec.spawnFence && !hasCancelStart) {
      this.cap.spawned(relay)
    }
    const onAbort = (): void => {
      if (managed.child.pid === undefined) {
        managed.child.cancelStart?.()
      }
    }
    if (signal?.aborted) {
      onAbort()
    } else {
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    let retryUnscoped = false
    let spawned: protocol.ProviderRelaySpawnResult
    try {
      spawned = await finishSpawn(relay, !!spec.spawnFence, acceptsWork, (result, failed) => {
        if ('relayId' in result) {
          this.options.log('relay-spawned', { relayId, pid: result.pid })
          if (!spec.spawnFence || hasCancelStart) {
            this.cap.spawned(relay)
          }
        } else {
          retryUnscoped = failed === true && !relay.clientClosed
          if (job && !rootCreated) {
            job.terminate()
          }
          this.remove(relay)
        }
        return result
      })
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
    if (!retryUnscoped) {
      return spawned
    }
    this.options.log('provider-scope-failed', { relayId, stderr: managed.stderrTail() })
    return this.spawn(spec, chatKey, policy, agent, keep, toolGrants, false, signal)
  }

  /** A second attach takes the relay over; the earlier stream simply stops receiving it. */
  async attach(
    clientId: string,
    stream: ProviderRelayStream,
    relayId: unknown,
    fromSeq: unknown,
    policy?: unknown,
    kept?: unknown
  ): Promise<protocol.ProviderRelayAttachResult> {
    // An ended relay's expiry keeps running through attaches: it lives at most a day after it ends.
    const relay = this.requireRelay(relayId)
    relay.idleStopPolicy.configure(readProviderRelayDetachPolicy(policy))
    relay.pending.kept.sendOnAttach = kept === true
    try {
      const attached = await relay.attach(
        clientId,
        stream,
        typeof fromSeq === 'number' ? fromSeq : 0
      )
      // Only an attach that held counts: a failed one leaves the detach's deadline in place.
      if (relay.attachedClientId !== null) {
        this.cap.forget(relay)
      }
      // Echoed only by a daemon that stamped it on this attach's pieces.
      return stream.attachmentId === undefined
        ? attached
        : { ...attached, attachmentId: stream.attachmentId }
    } finally {
      // An ended relay with nothing left to ack is done once a client has seen its outcome.
      this.removeIfFinished(relay)
    }
  }

  async captureBeforeDelete(clientId: string, relayId: unknown): Promise<void> {
    if (this.platform === 'win32') {
      await this.requireAttached(clientId, relayId).captureBeforeDelete()
    }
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
    flags?: Parameters<typeof readProviderRelayAckFlags>[0]
  ): ReturnType<ProviderRelay['ack']> & { removedOn?: string | null } {
    const relay = this.requireAttached(clientId, relayId)
    const acked = relay.ack(
      typeof seq === 'number' ? seq : 0,
      typeof keepFrom === 'number' ? keepFrom : undefined,
      readProviderRelayAckFlags(flags)
    )
    this.removeIfFinished(relay)
    return this.registered(relay) ? acked : { ...acked, removedOn: this.daemonInstance }
  }

  /** Remove only when root+tree exit is proven (or already exited cleanly) and exit delivery drained. */
  async close(relayId: unknown, grace: unknown, finishedOnly = false, waitForLogin = true) {
    const relay = this.requireRelay(relayId)
    relay.waitForLogin = waitForLogin
    relay.clientClosed = true
    if (!(await closeAndLogProviderRelay(relay, grace, finishedOnly, this.options.log))) {
      return false
    }
    this.remove(relay)
    return true
  }

  async detach(clientId: string, relayId: unknown, policy?: unknown): Promise<void> {
    await this.requireRelay(relayId).detach(clientId, readProviderRelayDetachPolicy(policy))
  }

  /** `named`: those relays alone (skipping gone ones), so a few chats' check costs a few rows;
   *  else `chatKeys`: only those chats' relays (an app from before either filter sends none). */
  list(
    named?: readonly string[],
    chatKeys?: unknown,
    fenceProof = false,
    callerClientId?: string
  ): protocol.ProviderRelayListResult {
    const kept = this.toolRelayFront?.kept
    const relays = this.byChat
      .listed(this.relays, named, chatKeys)
      .map((r) => listedProviderRelayInfo(r, callerClientId, kept?.holds(r.relayId) === true))
    const fenced = fenceProof && !this.disposed && this.daemonInstance
    return { ...(fenced && { spawnFencedThroughMs: this.spawnFence.advance() }), relays }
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
    this.expiring.clear()
    const relays = [...this.relays.values()]
    this.relays.clear()
    this.byChat.clear()
    await this.windowsJobs.dispose(Promise.all(relays.map((r) => r.dispose())), DISPOSE_WAIT_MS)
  }

  private requireRelay(relayId: unknown): ProviderRelay {
    const relay = typeof relayId === 'string' ? this.relays.get(relayId) : undefined
    if (!relay) {
      throw new ProviderRelayError('relay_not_found')
    }
    return relay
  }

  private requireAttached(clientId: string, relayId: unknown): ProviderRelay {
    const relay = this.requireRelay(relayId)
    if (relay.attachedClientId !== clientId) {
      throw new ProviderRelayError('relay_not_attached')
    }
    return relay
  }

  private registered(relay: ProviderRelay): boolean {
    return this.relays.get(relay.relayId) === relay
  }

  private removeIfFinished = (relay: ProviderRelay): void =>
    void (relay.finished && this.remove(relay))

  private remove(relay: ProviderRelay): void {
    this.retention.clear(relay)
    this.expiring.delete(relay)
    this.toolRelayFront?.forgetKept(relay.relayId)
    this.windowsJobs.retire(relay.relayId)
    if (this.registered(relay)) {
      this.cap.forget(relay)
      this.byChat.removeFrom(this.relays, relay)
      void relay.dispose()
      this.options.onLiveCountChanged()
    }
  }

  private expireWhenAbandoned(relay: ProviderRelay): void {
    // A late stdout end on an already removed relay must not pin it with a timer.
    // Attached or not: a client that stops acking can't keep an ended agent's output forever.
    void (this.registered(relay) && !this.expiring.has(relay) && this.retention.schedule(relay))
  }

  private expireEndedRelay(relay: ProviderRelay): void {
    if (this.disposed || !this.registered(relay) || relay.live) {
      return
    }
    if (relay.closeState.settled) {
      this.remove(relay)
      return
    }
    if (this.expiring.has(relay)) {
      return
    }
    this.expiring.add(relay)
    void this.expireUnsettledRelay(relay)
  }

  private async expireUnsettledRelay(relay: ProviderRelay): Promise<void> {
    try {
      let closed = false
      if (relay.closeState.closing) {
        await relay.closeState.waitForClose()
      } else {
        closed = await closeExpiredProviderRelay(relay, this.options.log)
      }
      if (
        !this.disposed &&
        this.registered(relay) &&
        !relay.live &&
        (closed || relay.closeState.settled)
      ) {
        this.remove(relay)
      }
    } catch (error) {
      this.options.log('relay-expire-close-failed', {
        relayId: relay.relayId,
        error: errorMessage(error)
      })
    } finally {
      this.expiring.delete(relay)
      if (!this.disposed && this.registered(relay) && !relay.live && !relay.closeState.settled) {
        this.retention.scheduleRetry(relay)
      }
    }
  }

  private prepare(): Promise<directory.ProviderRelayDirectory> {
    return (this.ready ??= (
      this.options.prepareDirectory ?? directory.prepareProviderRelayDirectory
    )(this.options.runtimeDir).catch(
      (error: unknown) => ((this.ready = null), Promise.reject(error))
    ))
  }
}
