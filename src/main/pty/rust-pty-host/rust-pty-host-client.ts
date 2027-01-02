import type { Writable } from 'node:stream'
import { RustPtyHandle, type RustPtyBridgeTransport } from './rust-pty-handle'
import {
  connectDetachedRustPtySocket,
  parseDetachedHelloResult,
  type DetachedRustPtyExitedSummary,
  type DetachedRustPtySessionSummary,
  type RustPtyHostEndpoint
} from './rust-pty-host-endpoint'
import {
  attachRustPtyStreamDecoder,
  openRustPtyClientStream,
  type OpenedRustPtyStream,
  type RustPtyClientStreamInit
} from './rust-pty-host-transport'
import { RustPtyRpcChannel } from './rust-pty-rpc-channel'
import { spawnRustPtyOverRpc } from './rust-pty-spawn-rpc'
import {
  parseHostEventMessage,
  resolveBundledConptyDllPath,
  RustPtyFrameDecoder,
  type BufferedPtyEvent,
  type RustPtySpawnOptions
} from './rust-pty-wire'
import { isRecord } from '#shared/validation/record'

export type { RustPtySpawnOptions }

// Keep claim-retry worst case (2 attempts) under the 15s rpcTimeoutMs in daemon-live-handover.ts; cold-start connect passes 8s explicitly.
const DEFAULT_DETACHED_HELLO_TIMEOUT_MS = 5_000

/** Sending one of these to a PTY a second time changes nothing. */
const REPEATABLE_CONTROLS: ReadonlySet<unknown> = new Set(['resize', 'kill', 'pause', 'resume'])

export class RustPtyHostClient {
  readonly endpoint: RustPtyHostEndpoint | null
  readonly isDetachedHost: boolean
  hostPid: number | null = null
  initialSessions: readonly DetachedRustPtySessionSummary[] = []
  initialExitedSessions: readonly DetachedRustPtyExitedSummary[] = []

  private readonly stream: OpenedRustPtyStream
  private readonly writable: Writable
  private readonly rpc: RustPtyRpcChannel
  private readonly decoder = new RustPtyFrameDecoder()
  private readonly handles = new Map<number, RustPtyHandle>()
  private readonly earlyEvents = new Map<number, BufferedPtyEvent[]>()
  private readonly transport: RustPtyBridgeTransport
  private readonly conptyDllPathPromise: Promise<string | undefined>
  private nextPtyId = 1
  private closed = false
  private shuttingDown = false
  private detaching = false
  private handoverPrepared = false
  private suspended: readonly RustPtyHandle[] = []
  /** The host drops what reaches it after a successor's claim, before this side sees the close. */
  private readonly sentSinceFence: Record<string, unknown>[] = []
  private readonly onClosed: () => void
  private readonly exitHook: () => void

  constructor(binaryPathOrInit: string | RustPtyClientStreamInit, onClosed: () => void) {
    const init: RustPtyClientStreamInit =
      typeof binaryPathOrInit === 'string'
        ? { kind: 'stdio', binaryPath: binaryPathOrInit }
        : binaryPathOrInit
    this.onClosed = onClosed
    this.isDetachedHost = init.kind === 'detached'
    this.endpoint = init.kind === 'detached' ? init.endpoint : null
    this.conptyDllPathPromise = init.binaryPath
      ? resolveBundledConptyDllPath(init.binaryPath)
      : Promise.resolve(undefined)

    const failClosed = (error: unknown): void => {
      if (!this.closed) {
        this.closeInternal(error instanceof Error ? error : new Error(String(error)))
      }
    }
    this.stream = openRustPtyClientStream(init, failClosed)
    this.writable = this.stream.writable
    this.rpc = new RustPtyRpcChannel(this.writable, () => this.closed, failClosed)
    this.transport = {
      isClosed: () => this.closed,
      writePty: (ptyId, data) => this.rpc.sendChunkedWrite(ptyId, data),
      fencedWritePty: (ptyId, expectedFgPgid, data) =>
        this.rpc.sendChunkedWrite(ptyId, data, expectedFgPgid),
      sendControl: (command) => {
        if (this.handoverPrepared && REPEATABLE_CONTROLS.has(command.op)) {
          this.sentSinceFence.push(command)
        }
        this.rpc.sendJson(command)
      },
      callControl: (command, timeoutMs) => this.rpc.call(command, timeoutMs),
      unregisterHandle: (ptyId) => {
        this.handles.delete(ptyId)
        this.earlyEvents.delete(ptyId)
        this.rpc.dropPtyWrites(ptyId)
      }
    }

    attachRustPtyStreamDecoder({
      readable: this.stream.readable,
      decoder: this.decoder,
      onDataFrame: (ptyId, event) => this.dispatchEvent(ptyId, event),
      onJsonFrame: (value) => this.handleJsonMessage(value),
      onError: failClosed
    })
    this.writable.on('error', failClosed)
    this.writable.once('close', () => failClosed(new Error('orca-terminal-host transport closed')))

    this.exitHook = () => {
      try {
        this.writable.destroy()
      } catch {}
    }
    process.once('exit', this.exitHook)
  }

  static async connectDetached(params: {
    endpoint: RustPtyHostEndpoint
    binaryPath?: string
    claimController?: boolean
    handoverId?: string
    startBuffered?: boolean
    retainReplayBuffers?: boolean
    timeoutMs?: number
    onClosed: () => void
  }): Promise<RustPtyHostClient> {
    const { socket, token } = await connectDetachedRustPtySocket(params.endpoint, params.timeoutMs)
    const client = new RustPtyHostClient(
      { kind: 'detached', socket, endpoint: params.endpoint, binaryPath: params.binaryPath },
      params.onClosed
    )
    try {
      const raw = await client.rpc.call(
        {
          op: 'hello',
          token,
          claimController: params.claimController === true,
          handoverId: params.handoverId,
          startBuffered: params.startBuffered === true,
          ...(params.retainReplayBuffers === undefined
            ? {}
            : { retainReplayBuffers: params.retainReplayBuffers })
        },
        params.timeoutMs ?? DEFAULT_DETACHED_HELLO_TIMEOUT_MS
      )
      const hello = parseDetachedHelloResult(raw)
      if (!hello) {
        throw new Error('Invalid hello response from detached orca-terminal-host')
      }
      client.hostPid = hello.pid > 0 ? hello.pid : null
      client.nextPtyId = Math.max(1, hello.nextPtyId)
      client.initialSessions = hello.sessions
      client.initialExitedSessions = hello.exitedSessions
      return client
    } catch (error) {
      client.detaching = true
      client.closeInternal(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  get isClosed(): boolean {
    return this.closed
  }

  async ping(timeoutMs = 3_000): Promise<boolean> {
    const payload = await this.rpc.call({ op: 'ping' }, timeoutMs)
    return isRecord(payload) && payload.pong === true
  }

  async prepareHandover(handoverId: string): Promise<boolean> {
    const payload = await this.rpc.call({ op: 'prepareHandover', handoverId }, 5_000)
    if (!isRecord(payload) || typeof payload.controllerEpoch !== 'number') {
      throw new Error('Invalid prepareHandover response from orca-terminal-host')
    }
    this.handoverPrepared = true
    return payload.handoverId === handoverId
  }

  async abortHandover(timeoutMs = 5_000): Promise<void> {
    await this.rpc.call({ op: 'abortHandover' }, timeoutMs)
    this.handoverPrepared = false
    this.sentSinceFence.length = 0
  }

  /** Closed by a successor's claim rather than by this daemon. */
  get awaitsTakeBack(): boolean {
    return this.handoverPrepared && !this.detaching
  }

  async resumeStream(timeoutMs = 5_000): Promise<void> {
    await this.rpc.call({ op: 'resumeStream' }, timeoutMs)
  }

  async getReplayBuffer(ptyId: number, timeoutMs = 5_000): Promise<Buffer> {
    const payload = await this.rpc.call({ op: 'getReplayBuffer', ptyId }, timeoutMs)
    if (!isRecord(payload) || typeof payload.dataBase64 !== 'string') {
      throw new Error('Invalid getReplayBuffer response from orca-terminal-host')
    }
    return Buffer.from(payload.dataBase64, 'base64')
  }

  /** Moves the PTYs a successor's claim took from `evicted` to this connection, then resumes their output. */
  async takeBackPtys(evicted: RustPtyHostClient): Promise<void> {
    const live = new Map(this.initialSessions.map((s) => [s.ptyId, s]))
    const exited = new Map(this.initialExitedSessions.map((s) => [s.ptyId, s]))
    const handles = evicted.suspended.filter((handle) => !handle.hasExited)
    // Losing this connection too must leave the PTYs waiting, not end them.
    this.handoverPrepared = true
    try {
      for (const handle of handles) {
        this.handles.set(handle.handleId, handle)
        handle.takeBack(this.transport, live.get(handle.handleId)?.fgPgid ?? 0)
      }
      await this.resumeStream()
      for (const { handleId } of handles) {
        if (live.has(handleId)) {
          // Clears the mark that lets the host end a dead controller's PTYs after a minute.
          await this.getReplayBuffer(handleId)
        }
      }
      // Its reply follows every kept frame, so an exit still missing went to the dead successor.
      await this.ping()
    } catch (error) {
      await this.rpc.call({ op: 'detach' }, 2_000).catch(() => {})
      this.closeInternal(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
    this.handoverPrepared = false
    evicted.suspended = []
    for (const handle of handles) {
      handle.sendMissed(live.get(handle.handleId))
      const exit = exited.get(handle.handleId)
      if (exit) {
        handle.handleExit(exit.exitCode, exit.signal)
      } else if (!live.has(handle.handleId)) {
        handle.handleHostLost()
      }
    }
  }

  adoptPty(params: {
    ptyId: number
    pid: number
    cols: number
    rows: number
    shellPath: string
    ptsName?: string
    hasJob?: boolean
    usesSystemConpty?: boolean
    initialFgPgid?: number
    initialUtf8Carry?: Buffer
  }): RustPtyHandle {
    if (this.closed) {
      throw new Error('orca-terminal-host bridge is closed')
    }
    this.nextPtyId = Math.max(this.nextPtyId, params.ptyId + 1)
    const handle = new RustPtyHandle({
      handleId: params.ptyId,
      pid: params.pid,
      cols: params.cols,
      rows: params.rows,
      shellPath: params.shellPath,
      ptsName: params.ptsName,
      hasJob: params.hasJob,
      usesSystemConpty: params.usesSystemConpty,
      initialFgPgid: params.initialFgPgid,
      initialUtf8Carry: params.initialUtf8Carry,
      transport: this.transport
    })
    this.handles.set(params.ptyId, handle)
    return handle
  }

  spawnPty(
    file: string,
    args: string[],
    options: RustPtySpawnOptions = {}
  ): Promise<RustPtyHandle> {
    return spawnRustPtyOverRpc({
      ptyId: this.nextPtyId++,
      file,
      args,
      options,
      conptyDllPathPromise: this.conptyDllPathPromise,
      isClosed: () => this.closed,
      rpc: this.rpc,
      transport: this.transport,
      earlyEvents: this.earlyEvents,
      handles: this.handles
    })
  }

  async detach(): Promise<void> {
    if (!this.closed) {
      this.detaching = true
      await this.rpc.call({ op: 'detach' }, 2_000).catch(() => {})
      this.closeInternal(new Error('orca-terminal-host detached'))
    }
  }

  async shutdownIfIdle(): Promise<boolean> {
    if (this.closed) {
      return false
    }
    const res = await this.rpc.call({ op: 'shutdownIfIdle' }, 2_000).catch(() => null)
    const retiring = isRecord(res) && res.retiring === true
    if (retiring) {
      this.shuttingDown = true
      this.closeInternal(new Error('orca-terminal-host retired while idle'))
    }
    return retiring
  }

  async shutdown(options?: { skipRpc?: boolean }): Promise<void> {
    if (!this.closed) {
      this.shuttingDown = true
      if (!options?.skipRpc) {
        await this.rpc.call({ op: 'shutdown' }, 2_000).catch(() => {})
      }
      this.closeInternal(new Error('orca-terminal-host shut down'))
    }
  }

  private dispatchEvent(ptyId: number, event: BufferedPtyEvent): void {
    const queued = this.earlyEvents.get(ptyId)
    if (queued) {
      queued.push(event)
    } else {
      this.handles.get(ptyId)?.deliverBufferedEvent(event)
    }
  }

  private handleJsonMessage(message: unknown): void {
    if (!isRecord(message)) {
      return
    }
    if (typeof message.id === 'number') {
      this.rpc.resolveReply(message.id, message.ok === true, message.payload, message.error)
      return
    }
    const parsed = parseHostEventMessage(message)
    if (parsed) {
      this.dispatchEvent(parsed.ptyId, parsed.event)
    }
  }

  private closeInternal(error: Error): void {
    if (this.closed) {
      return
    }
    this.closed = true
    process.removeListener('exit', this.exitHook)
    this.onClosed()
    this.rpc.rejectAll(error)
    this.earlyEvents.clear()
    try {
      const liveHandles = Array.from(this.handles.values())
      const detachOnly = this.detaching || this.handoverPrepared
      if (!this.shuttingDown && !detachOnly && liveHandles.length > 0) {
        console.warn(
          `[rust-pty-host] bridge lost (${error.message}); ending ${liveHandles.length} live PTY(s) as host loss`
        )
      }
      this.suspended = this.awaitsTakeBack ? liveHandles : []
      for (const handle of liveHandles) {
        try {
          if (this.awaitsTakeBack) {
            handle.suspend(this.sentSinceFence.filter((c) => c.ptyId === handle.handleId))
          } else if (detachOnly) {
            handle.detachLocally()
          } else {
            handle.handleHostLost()
          }
        } catch (err) {
          console.error('[rust-pty-host] handle cleanup threw during host close:', err)
        }
      }
      this.handles.clear()
    } finally {
      this.stream.closeTransport()
    }
  }
}
