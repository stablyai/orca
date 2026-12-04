import type * as pty from 'node-pty'
import { basename } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { JobTerminationOutcome } from '../../windows/windows-pty-job'
import {
  isRecord,
  parseInspectResult,
  parsePositiveIntArray,
  type RustPtyInspectResult
} from './rust-pty-wire'

export type { RustPtyInspectResult }

export type RustPtyBridgeTransport = {
  isClosed: () => boolean
  writePty: (ptyId: number, data: string) => void
  fencedWritePty: (ptyId: number, expectedFgPgid: number, data: string) => void
  sendControl: (command: Record<string, unknown>) => void
  callControl: (command: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>
  unregisterHandle: (ptyId: number) => void
}

function invokeSafely<T>(listeners: Iterable<(arg: T) => void>, arg: T): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(arg)
    } catch (error) {
      console.error('[rust-pty-host] PTY listener threw:', error)
    }
  }
}

export class RustPtyHandle implements pty.IPty {
  readonly isRustPtyHost = true
  readonly processNameIsSpawnFile = true
  readonly usesSystemConpty = process.platform === 'win32'
  readonly handleId: number
  readonly pid: number
  readonly ptsName: string | undefined
  readonly handleFlowControl = false
  cols: number
  rows: number
  _writable = true

  private processName: string
  private readonly hasJob: boolean
  private readonly transport: RustPtyBridgeTransport
  private readonly decoder = new StringDecoder('utf8')
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
  private readonly closeListeners = new Set<() => void>()
  private readonly errorListeners = new Set<(error?: unknown) => void>()
  private exited = false
  private disposed = false
  private hostLost = false

  constructor(params: {
    handleId: number
    pid: number
    cols: number
    rows: number
    shellPath: string
    ptsName?: string
    hasJob?: boolean
    transport: RustPtyBridgeTransport
  }) {
    this.handleId = params.handleId
    this.pid = params.pid
    this.cols = params.cols
    this.rows = params.rows
    this.processName = basename(params.shellPath) || params.shellPath
    this.ptsName = params.ptsName
    this.hasJob = params.hasJob === true
    this.transport = params.transport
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

  write(data: string): void {
    if (this._writable && !this.exited && !this.disposed && data.length > 0) {
      this.transport.writePty(this.handleId, data)
    }
  }

  fencedWrite(expectedFgPgid: number, data: string): void {
    if (this._writable && !this.exited && !this.disposed && data.length > 0) {
      this.transport.fencedWritePty(this.handleId, expectedFgPgid, data)
    }
  }

  resize(cols: number, rows: number): void {
    if (this.exited || this.disposed) {
      return
    }
    this.cols = Math.max(1, Math.trunc(cols))
    this.rows = Math.max(1, Math.trunc(rows))
    this.transport.sendControl({
      op: 'resize',
      ptyId: this.handleId,
      cols: this.cols,
      rows: this.rows
    })
  }

  pause(): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'pause', ptyId: this.handleId })
    }
  }

  resume(): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'resume', ptyId: this.handleId })
    }
  }

  clear(): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'clear', ptyId: this.handleId })
    }
  }

  kill(signal?: string): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({
        op: 'kill',
        ptyId: this.handleId,
        ...(signal ? { signal } : {})
      })
    }
  }

  signalProcess(signal: string): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'signal', ptyId: this.handleId, signal })
    }
  }

  destroy(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this._writable = false
    this.transport.sendControl({ op: 'dispose', ptyId: this.handleId })
    this.transport.unregisterHandle(this.handleId)
    this.clearListeners()
  }

  /**
   * Synchronous foreground-group reads stay undefined so sync callers never act on a stale
   * cached PGID; async callers use `getForegroundProcessGroupAsync()` for live kernel `tcgetpgrp`.
   */
  getForegroundProcessGroup(): number | null | undefined {
    return undefined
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

  /** Windows per-PTY Job Object termination hook (`SelfOwnedPty`). */
  terminateOwnedTree(): JobTerminationOutcome {
    if (
      process.platform !== 'win32' ||
      !this.hasJob ||
      this.exited ||
      this.disposed ||
      this.transport.isClosed()
    ) {
      return 'unavailable'
    }
    this.transport.sendControl({ op: 'terminateJob', ptyId: this.handleId })
    return 'terminated'
  }

  /** Never fabricate sync Windows job membership; async callers use `listOwnedProcessIdsAsync()`. */
  listOwnedProcessIds(): readonly number[] | null {
    return null
  }

  /** Live Windows per-PTY Job Object membership query for idle/teardown checks. */
  async listOwnedProcessIdsAsync(): Promise<readonly number[] | null> {
    if (process.platform !== 'win32' || !this.hasJob || this.exited || this.disposed) {
      return null
    }
    try {
      const raw = await this.transport.callControl(
        { op: 'listJobPids', ptyId: this.handleId },
        1_500
      )
      return isRecord(raw) ? parsePositiveIntArray(raw.pids) : null
    } catch {
      return null
    }
  }

  async inspectProcess(): Promise<RustPtyInspectResult | null> {
    if (this.exited || this.disposed) {
      return null
    }
    try {
      const result = parseInspectResult(
        this.handleId,
        await this.transport.callControl({ op: 'inspect', ptyId: this.handleId }, 2_000)
      )
      if (!result) {
        return null
      }
      if (result.foregroundProcess) {
        this.processName = result.foregroundProcess
      }
      return result
    } catch {
      return null
    }
  }

  /** @internal */
  handleData(_fgPgid: number, bytes: Buffer): void {
    if (this.disposed) {
      return
    }
    const text = this.decoder.write(bytes)
    if (text.length > 0) {
      invokeSafely(this.dataListeners, text)
    }
  }

  /** @internal */
  handleInputClosed(reason: string): void {
    if (this.disposed || this.exited) {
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
    const tail = this.decoder.end()
    if (tail.length > 0 && !this.disposed) {
      invokeSafely(this.dataListeners, tail)
    }
    this.transport.unregisterHandle(this.handleId)
    if (!this.disposed) {
      const event = signal !== undefined ? { exitCode, signal } : { exitCode }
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
