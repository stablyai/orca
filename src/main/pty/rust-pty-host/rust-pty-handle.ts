import type * as pty from 'node-pty'
import { basename } from 'node:path'
import type { JobTerminationOutcome } from '../../windows/windows-pty-job'
import { Utf8CarryDecoder } from './utf8-carry-decoder'
import {
  invokeListenerSafely as invokeSafely,
  type BufferedPtyEvent,
  type RustPtyInspectResult
} from './rust-pty-wire'
import {
  inspectRustPtyProcess,
  listRustPtyOwnedProcessIds,
  terminateRustPtyOwnedTree
} from './rust-pty-handle-inspection'

export type RustPtyBridgeTransport = {
  isClosed: () => boolean
  writePty: (ptyId: number, data: string) => void | false
  fencedWritePty: (ptyId: number, expectedFgPgid: number, data: string) => void
  sendControl: (command: Record<string, unknown>) => void
  callControl: (command: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>
  unregisterHandle: (ptyId: number) => void
}

export class RustPtyHandle implements pty.IPty {
  readonly isRustPtyHost = true
  readonly processNameIsSpawnFile = true
  readonly usesSystemConpty: boolean
  readonly handleId: number
  readonly pid: number
  readonly ptsName: string | undefined
  readonly handleFlowControl = false
  cols: number
  rows: number
  _writable = true

  private processName: string
  private lastFgPgid: number | null = null
  readonly hasJob: boolean
  private transport: RustPtyBridgeTransport
  private readonly decoder: Utf8CarryDecoder
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
  private readonly closeListeners = new Set<() => void>()
  private readonly errorListeners = new Set<(error?: unknown) => void>()
  private exited = false
  private exitEvent: { exitCode: number; signal?: number } | null = null
  private disposed = false
  private hostLost = false
  /** Set while a successor may hold the PTY: the newest request of each kind, for a takeback to send. */
  private missed: Map<unknown, Record<string, unknown>> | null = null

  constructor(params: {
    handleId: number
    pid: number
    cols: number
    rows: number
    shellPath: string
    ptsName?: string
    hasJob?: boolean
    usesSystemConpty?: boolean
    initialFgPgid?: number
    initialUtf8Carry?: Buffer
    transport: RustPtyBridgeTransport
  }) {
    this.handleId = params.handleId
    this.pid = params.pid
    this.cols = params.cols
    this.rows = params.rows
    this.processName = basename(params.shellPath) || params.shellPath
    this.ptsName = params.ptsName
    this.hasJob = params.hasJob === true
    this.usesSystemConpty = params.usesSystemConpty ?? process.platform === 'win32'
    if (process.platform !== 'win32' && params.initialFgPgid && params.initialFgPgid > 0) {
      this.lastFgPgid = params.initialFgPgid
    }
    this.decoder = new Utf8CarryDecoder(params.initialUtf8Carry)
    this.transport = params.transport
  }

  getUtf8Carry(): Buffer {
    return this.decoder.peekCarry()
  }

  get hasExited(): boolean {
    return this.exited
  }

  /** A successor claimed the host. Listeners stay until this PTY is taken back or detached. */
  suspend(unconfirmed: readonly Record<string, unknown>[] = []): void {
    if (this.disposed || this.exited || this.missed) {
      return
    }
    this.missed = new Map()
    for (const command of unconfirmed) {
      this.keepNewest(this.missed, command)
    }
  }

  /** Last in the order too, so a pause after a resume is not undone by it. */
  private keepNewest(
    missed: Map<unknown, Record<string, unknown>>,
    command: Record<string, unknown>
  ): void {
    missed.delete(command.op)
    missed.set(command.op, command)
  }

  /** Before output resumes; `sendMissed` follows once the host answers this controller again. */
  takeBack(transport: RustPtyBridgeTransport, fgPgid: number): void {
    this.transport = transport
    if (process.platform !== 'win32') {
      this.lastFgPgid = fgPgid > 0 ? fgPgid : null
    }
  }

  sendMissed(size?: { cols: number; rows: number }): void {
    const missed = this.missed
    this.missed = null
    if (!missed || this.exited) {
      return
    }
    if (size && !this.disposed && (size.cols !== this.cols || size.rows !== this.rows)) {
      const resize = { op: 'resize', ptyId: this.handleId, cols: this.cols, rows: this.rows }
      missed.set('resize', missed.get('resize') ?? resize)
    }
    for (const command of missed.values()) {
      this.transport.sendControl(command)
    }
  }

  private sendControl(command: Record<string, unknown>): void {
    if (this.missed) {
      this.keepNewest(this.missed, command)
    } else {
      this.transport.sendControl(command)
    }
  }

  detachLocally(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this._writable = false
    this.missed = null
    this.lastFgPgid = null
    this.transport.unregisterHandle(this.handleId)
    this.clearListeners()
  }

  get process(): string {
    return this.processName
  }

  get wasHostLost(): boolean {
    return this.hostLost
  }

  readonly onData: pty.IEvent<string> = (listener) => {
    this.dataListeners.add(listener)
    return { dispose: () => this.dataListeners.delete(listener) }
  }

  readonly onExit: pty.IEvent<{ exitCode: number; signal?: number }> = (listener) => {
    if (this.exitEvent && !this.disposed) {
      const event = this.exitEvent
      let subscriptionDisposed = false
      queueMicrotask(() => {
        if (!subscriptionDisposed && !this.disposed) {
          invokeSafely([listener], event)
        }
      })
      return {
        dispose: () => {
          subscriptionDisposed = true
        }
      }
    }
    this.exitListeners.add(listener)
    return { dispose: () => this.exitListeners.delete(listener) }
  }

  on(event: 'close' | 'error', listener: (error?: unknown) => void): void {
    if (event === 'close') {
      this.closeListeners.add(() => listener())
    } else {
      this.errorListeners.add(listener)
    }
  }

  write(data: string): void | false {
    if (this._writable && !this.missed && !this.exited && !this.disposed && data.length > 0) {
      return this.transport.writePty(this.handleId, data)
    }
    return false
  }

  fencedWrite(expectedFgPgid: number, data: string): void {
    if (this._writable && !this.missed && !this.exited && !this.disposed && data.length > 0) {
      this.transport.fencedWritePty(this.handleId, expectedFgPgid, data)
    }
  }

  resize(cols: number, rows: number, pixels?: [number, number]): void {
    if (this.exited || this.disposed) {
      return
    }
    this.cols = Math.max(1, Math.trunc(cols))
    this.rows = Math.max(1, Math.trunc(rows))
    this.sendControl({
      op: 'resize',
      ptyId: this.handleId,
      cols: this.cols,
      rows: this.rows,
      pixels
    })
  }

  pause(): void {
    if (!this.exited && !this.disposed) {
      this.sendControl({ op: 'pause', ptyId: this.handleId })
    }
  }

  resume(): void {
    if (!this.exited && !this.disposed) {
      this.sendControl({ op: 'resume', ptyId: this.handleId })
    }
  }

  clear(): void {
    if (!this.exited && !this.disposed && process.platform === 'win32' && !this.usesSystemConpty) {
      this.sendControl({ op: 'clear', ptyId: this.handleId })
    }
  }

  kill(signal?: string): void {
    if (!this.exited && !this.disposed) {
      this.sendControl({
        op: 'kill',
        ptyId: this.handleId,
        ...(signal ? { signal } : {})
      })
    }
  }

  signalProcess(signal: string): void {
    if (!this.exited && !this.disposed) {
      this.sendControl({ op: 'signal', ptyId: this.handleId, signal })
    }
  }

  destroy(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this._writable = false
    this.lastFgPgid = null
    this.sendControl({ op: 'dispose', ptyId: this.handleId })
    this.transport.unregisterHandle(this.handleId)
    this.clearListeners()
  }

  /**
   * Returns the foreground PGID sampled by the Rust reader alongside the most recent output frame
   * (used synchronously by startup query asker-tracking and fenced writes); async idle checks use
   * `getForegroundProcessGroupAsync()` for a fresh kernel `tcgetpgrp` round-trip.
   */
  getForegroundProcessGroup(): number | null | undefined {
    return process.platform === 'win32' ? undefined : this.lastFgPgid
  }

  /** Live kernel `tcgetpgrp(master_fd)` query over the stdio bridge for coherent idle checks. */
  async getForegroundProcessGroupAsync(): Promise<number | null> {
    if (process.platform === 'win32' || this.exited || this.disposed) {
      return null
    }
    const info = await this.inspectProcess()
    if (!info || !info.alive) {
      return null
    }
    return typeof info.fgPgid === 'number' && info.fgPgid > 0 ? info.fgPgid : null
  }

  terminateOwnedTree(): Promise<JobTerminationOutcome> {
    return terminateRustPtyOwnedTree({
      handleId: this.handleId,
      pid: this.pid,
      hasJob: this.hasJob,
      exited: this.exited,
      disposed: this.disposed,
      transport: this.transport
    })
  }

  listOwnedProcessIds(): readonly number[] | null {
    return null
  }

  listOwnedProcessIdsAsync(): Promise<readonly number[] | null> {
    return listRustPtyOwnedProcessIds({
      handleId: this.handleId,
      hasJob: this.hasJob,
      exited: this.exited,
      disposed: this.disposed,
      transport: this.transport
    })
  }

  async inspectProcess(): Promise<RustPtyInspectResult | null> {
    const result = await inspectRustPtyProcess({
      handleId: this.handleId,
      exited: this.exited,
      disposed: this.disposed,
      transport: this.transport
    })
    if (!result) {
      return null
    }
    if (result.foregroundProcess) {
      this.processName = result.foregroundProcess
    }
    this.lastFgPgid = typeof result.fgPgid === 'number' && result.fgPgid > 0 ? result.fgPgid : null
    return result
  }

  /** @internal */
  deliverBufferedEvent(event: BufferedPtyEvent): void {
    if (event.type === 'data') {
      this.handleData(event.fgPgid, event.data)
    } else if (event.type === 'inputClosed') {
      this.handleInputClosed(event.reason)
    } else {
      this.handleExit(event.exitCode, event.signal)
    }
  }

  /** @internal */
  handleData(fgPgid: number, bytes: Buffer): void {
    if (this.disposed) {
      return
    }
    if (process.platform !== 'win32') {
      this.lastFgPgid = fgPgid > 0 ? fgPgid : null
    }
    const text = this.decoder.write(bytes)
    if (text.length > 0) {
      invokeSafely(this.dataListeners, text)
    }
  }

  /** @internal */
  handleInputClosed(reason: string): void {
    if (this.disposed || this.exited || reason === 'write_queue_overflow') {
      return
    }
    this._writable = false
    invokeSafely(this.errorListeners, new Error(reason))
    invokeSafely(this.closeListeners, undefined)
  }

  /** @internal */
  handleHostLost(): void {
    if (this.exited) {
      return
    }
    this.hostLost = true
    this.handleExit(-1)
  }

  /** @internal */
  handleExit(exitCode: number, signal?: number): void {
    if (this.exited) {
      return
    }
    this.exited = true
    this._writable = false
    this.lastFgPgid = null
    const tail = this.decoder.end()
    if (tail.length > 0 && !this.disposed) {
      invokeSafely(this.dataListeners, tail)
    }
    this.transport.unregisterHandle(this.handleId)
    if (!this.disposed) {
      const event = signal !== undefined ? { exitCode, signal } : { exitCode }
      this.exitEvent = event
      invokeSafely(this.exitListeners, event)
      this.clearListeners()
    }
  }

  private clearListeners(): void {
    this.dataListeners.clear()
    this.exitListeners.clear()
    this.closeListeners.clear()
    this.errorListeners.clear()
  }
}
