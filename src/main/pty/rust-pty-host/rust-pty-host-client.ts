import { spawnProcess } from '@orca/process-host'
import type { Writable } from 'node:stream'
import { recordConptySpawnStartedAt } from '../../windows/conpty-spawn-time'
import { getPtyActiveProcessLimit } from '../../windows/windows-pty-process-limit'
import { RustPtyHandle, type RustPtyBridgeTransport } from './rust-pty-handle'
import { RustPtyRpcChannel } from './rust-pty-rpc-channel'
import { attachPtySpawnRetirement } from './rust-pty-spawn-retirement'
import {
  buildRustPtySpawnPayload,
  isRecord,
  resolveBundledConptyDllPath,
  RustPtyFrameDecoder,
  type BufferedPtyEvent,
  type DecodedHostFrame,
  type RustPtySpawnOptions
} from './rust-pty-wire'

export type { RustPtySpawnOptions }

const DEFAULT_RPC_TIMEOUT_MS = 10_000
const DISPOSE_RETIREMENT_TIMEOUT_MS = 15_000
const FORCE_KILL_GRACE_MS = 1_500

export class RustPtyHostClient {
  private readonly child: ReturnType<typeof spawnProcess>
  private readonly stdin: Writable
  private readonly rpc: RustPtyRpcChannel
  private readonly decoder = new RustPtyFrameDecoder()
  private readonly handles = new Map<number, RustPtyHandle>()
  private readonly earlyEvents = new Map<number, BufferedPtyEvent[]>()
  private readonly transport: RustPtyBridgeTransport
  private readonly conptyDllPathPromise: Promise<string | undefined>
  private nextPtyId = 1
  private closed = false
  private shuttingDown = false
  private childExited = false
  private forceKillTimer: ReturnType<typeof setTimeout> | null = null
  private readonly onClosed: () => void
  private readonly exitHook: () => void

  constructor(binaryPath: string, onClosed: () => void) {
    this.onClosed = onClosed
    this.conptyDllPathPromise = resolveBundledConptyDllPath(binaryPath)
    this.child = spawnProcess({
      program: binaryPath,
      args: ['--pty-bridge'],
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const { stdin, stdout, stderr } = this.child
    if (!stdin || !stdout || !stderr) {
      throw new Error('orca-terminal-host spawned without stdio pipes')
    }
    this.stdin = stdin
    this.rpc = new RustPtyRpcChannel(stdin, () => this.closed)

    this.transport = {
      isClosed: () => this.closed,
      writePty: (ptyId, data) => this.rpc.sendChunkedWrite(ptyId, data),
      fencedWritePty: (ptyId, expectedFgPgid, data) =>
        this.rpc.sendChunkedWrite(ptyId, data, expectedFgPgid),
      sendControl: (command) => this.rpc.sendJson(command),
      callControl: (command, timeoutMs) => this.rpc.call(command, timeoutMs),
      unregisterHandle: (ptyId) => {
        this.handles.delete(ptyId)
        this.earlyEvents.delete(ptyId)
        this.rpc.dropPtyWrites(ptyId)
      }
    }

    stdout.on('data', (chunk: Buffer) => {
      let frames: DecodedHostFrame[]
      try {
        frames = this.decoder.push(chunk)
      } catch (error) {
        this.closeInternal(error instanceof Error ? error : new Error(String(error)))
        return
      }
      for (const frame of frames) {
        try {
          if (frame.kind === 'data') {
            this.dispatchEvent(frame.ptyId, {
              type: 'data',
              fgPgid: frame.fgPgid,
              data: frame.data
            })
          } else {
            this.handleJsonMessage(frame.value)
          }
        } catch (error) {
          console.error('[rust-pty-host] frame delivery failed:', error)
        }
      }
    })

    stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim()
      if (text) {
        console.warn(`[rust-pty-host] ${text}`)
      }
    })
    this.stdin.on('error', () => {})
    this.child.once('error', (error) => this.closeInternal(error))
    this.child.once('close', (code, signal) => {
      this.childExited = true
      if (this.forceKillTimer) {
        clearTimeout(this.forceKillTimer)
        this.forceKillTimer = null
      }
      this.closeInternal(
        new Error(`orca-terminal-host exited (code=${String(code)}, signal=${String(signal)})`)
      )
    })

    this.exitHook = () => {
      try {
        this.stdin.destroy()
      } catch {}
    }
    process.once('exit', this.exitHook)
  }

  get isClosed(): boolean {
    return this.closed
  }

  async ping(timeoutMs = 3_000): Promise<boolean> {
    const payload = await this.rpc.call({ op: 'ping' }, timeoutMs)
    return isRecord(payload) && payload.pong === true
  }

  async spawnPty(
    file: string,
    args: string[],
    options: RustPtySpawnOptions = {}
  ): Promise<RustPtyHandle> {
    options.signal?.throwIfAborted()
    if (this.closed) {
      throw new Error('orca-terminal-host bridge is closed')
    }
    const ptyId = this.nextPtyId++
    const cols = Math.max(1, Math.trunc(options.cols ?? 80))
    const rows = Math.max(1, Math.trunc(options.rows ?? 24))
    const conptyDllPath = options.conptyDllPath ?? (await this.conptyDllPathPromise)
    options.signal?.throwIfAborted()
    if (this.closed) {
      throw new Error('orca-terminal-host bridge is closed')
    }
    const startedAt = Date.now()
    // Buffer frames arriving before the caller synchronously registers onData/onExit listeners.
    this.earlyEvents.set(ptyId, [])
    const spawnPayload = buildRustPtySpawnPayload({
      ptyId,
      file,
      args,
      cols,
      rows,
      options,
      conptyDllPath,
      activeProcessLimit: process.platform === 'win32' ? getPtyActiveProcessLimit() : null
    })
    const retireCancelledSpawn = (): Promise<void> =>
      this.closed
        ? Promise.resolve()
        : this.rpc.call({ op: 'dispose', ptyId }, DISPOSE_RETIREMENT_TIMEOUT_MS).then(
            () => undefined,
            () => undefined
          )
    let payload: unknown
    try {
      payload = await this.rpc.call(
        spawnPayload,
        options.spawnTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
        options.signal
      )
    } catch (error) {
      this.earlyEvents.delete(ptyId)
      throw attachPtySpawnRetirement(error, retireCancelledSpawn())
    }

    if (this.closed) {
      this.earlyEvents.delete(ptyId)
      throw new Error('orca-terminal-host bridge closed during spawn')
    }
    if (options.signal?.aborted) {
      this.earlyEvents.delete(ptyId)
      const retirement = retireCancelledSpawn()
      try {
        options.signal.throwIfAborted()
      } catch (abortErr) {
        throw attachPtySpawnRetirement(abortErr, retirement)
      }
    }
    if (!isRecord(payload) || typeof payload.pid !== 'number') {
      this.earlyEvents.delete(ptyId)
      const invalidErr = new Error('Invalid spawn response from orca-terminal-host')
      throw attachPtySpawnRetirement(invalidErr, retireCancelledSpawn())
    }

    const handle = new RustPtyHandle({
      handleId: ptyId,
      pid: payload.pid,
      cols,
      rows,
      shellPath: file,
      ...(typeof payload.ptsName === 'string' ? { ptsName: payload.ptsName } : {}),
      hasJob: payload.hasJob === true,
      usesSystemConpty: payload.usesSystemConpty === true,
      transport: this.transport
    })
    if (process.platform === 'win32') {
      recordConptySpawnStartedAt(handle, startedAt)
    }
    this.handles.set(ptyId, handle)
    setImmediate(() => {
      const queued = this.earlyEvents.get(ptyId)
      this.earlyEvents.delete(ptyId)
      for (const evt of queued ?? []) {
        handle.deliverBufferedEvent(evt)
      }
    })
    return handle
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
      return
    }
    const handle = this.handles.get(ptyId)
    if (handle) {
      handle.deliverBufferedEvent(event)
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
    if (typeof message.event === 'string' && typeof message.ptyId === 'number') {
      if (message.event === 'exit') {
        const exitCode = typeof message.exitCode === 'number' ? message.exitCode : 1
        const signal = typeof message.signal === 'number' ? message.signal : undefined
        this.dispatchEvent(message.ptyId, {
          type: 'exit',
          exitCode,
          ...(signal !== undefined ? { signal } : {})
        })
      } else if (message.event === 'inputClosed') {
        const reason = typeof message.reason === 'string' ? message.reason : 'input_closed'
        this.dispatchEvent(message.ptyId, { type: 'inputClosed', reason })
      }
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
      if (!this.shuttingDown && liveHandles.length > 0) {
        console.warn(
          `[rust-pty-host] bridge lost (${error.message}); ending ${liveHandles.length} live PTY(s) as host loss`
        )
      }
      for (const handle of liveHandles) {
        try {
          handle.handleHostLost()
        } catch (err) {
          console.error('[rust-pty-host] handleHostLost threw during host close:', err)
        }
      }
      this.handles.clear()
    } finally {
      try {
        this.stdin.destroy()
      } catch {}
      // Let orca-terminal-host observe stdin EOF and run dispose_all_sessions() before force-kill.
      if (!this.childExited && !this.forceKillTimer) {
        this.forceKillTimer = setTimeout(() => {
          this.forceKillTimer = null
          if (!this.childExited) {
            try {
              this.child.kill()
            } catch {}
          }
        }, FORCE_KILL_GRACE_MS)
        this.forceKillTimer.unref?.()
      }
    }
  }
}
