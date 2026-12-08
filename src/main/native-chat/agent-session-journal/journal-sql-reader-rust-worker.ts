import type { Serializable } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import type { JournalSqlReaderReply } from './journal-sql-reader-protocol'
import type { JournalSqlReaderWorkerData } from './journal-sql-reader-spawn'

export type RustReaderChildProcess = {
  readonly connected: boolean
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  readonly stderr: NodeJS.ReadableStream | null
  send(message: Serializable): boolean
  ref(): void
  unref(): void
  kill(): boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'exit', listener: (code: number | null) => void): unknown
}

export type SpawnRustReaderChild = (
  binary: string,
  workerData: JournalSqlReaderWorkerData
) => RustReaderChildProcess

// Half of ReaderSlot's 10 s open deadline, so Node still has time to open.
const RUST_READY_MS = 5_000

function isSerializable(value: unknown): value is Serializable {
  return value !== null && ['object', 'string', 'number', 'boolean'].includes(typeof value)
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function isJournalReply(value: unknown): value is JournalSqlReaderReply {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

// Find text must fold through the app's Markdown pipeline, which Rust cannot reproduce.
function needsNode(message: unknown): boolean {
  if (typeof message !== 'object' || message === null || !('operation' in message)) {
    return false
  }
  const { operation } = message
  if (typeof operation !== 'object' || operation === null || !('request' in operation)) {
    return false
  }
  const { request } = operation
  if (typeof request !== 'object' || request === null || !('operation' in request)) {
    return false
  }
  const read = request.operation
  return typeof read === 'object' && read !== null && 'kind' in read && read.kind === 'find-texts'
}

/**
 * Presents the native reader to ReaderSlot and uses Node on hosts without a native binary.
 */
export class RustJournalReaderWorker extends EventEmitter implements HostedWorkerThread {
  private rust: RustReaderChildProcess | null = null
  private node: HostedWorkerThread | null = null
  private rustReady = false
  private rustFailed = false
  private resolving = true
  private terminating = false
  private exitedEmitted = false
  private refRequested: boolean | null = null
  private queuedBeforeReady: unknown[] = []
  private readonly exitPromise = Promise.withResolvers<number>()

  constructor(
    private readonly workerData: JournalSqlReaderWorkerData,
    private readonly spawnNode: () => HostedWorkerThread,
    private readonly resolveBinary: () => Promise<string | null>,
    private readonly spawnChild: SpawnRustReaderChild,
    private readonly stopChild: (child: RustReaderChildProcess) => Promise<void>,
    private readonly onRustStartFailed: () => void = () => {}
  ) {
    super()
    void this.start()
  }

  get unreleasedBytes(): number | undefined {
    return this.node?.unreleasedBytes
  }

  postMessage(message: unknown): void {
    if (this.terminating) {
      return
    }
    if (this.resolving || (this.rust && !this.rustReady)) {
      this.queuedBeforeReady.push(message)
      return
    }
    if (this.rust && this.rustReady) {
      this.sendToRust(message)
      return
    }
    this.node?.postMessage(message)
  }

  ref(): void {
    this.refRequested = true
    this.rust?.ref()
    this.node?.ref()
  }

  unref(): void {
    this.refRequested = false
    this.rust?.unref()
    this.node?.unref()
  }

  terminate(): Promise<number> {
    if (this.terminating) {
      return this.exitPromise.promise
    }
    this.terminating = true
    this.queuedBeforeReady = []
    const waits: Promise<unknown>[] = []
    if (this.rust) {
      waits.push(this.stopChild(this.rust))
    }
    if (this.node) {
      waits.push(this.node.terminate().catch(() => 1))
    }
    void Promise.all(waits).then(() => this.emitExitOnce(0))
    return this.exitPromise.promise
  }

  private async start(): Promise<void> {
    const binary = await this.resolveBinary().catch(() => null)
    this.resolving = false
    if (this.terminating) {
      this.emitExitOnce(0)
      return
    }
    if (!binary) {
      this.startNodeOnly()
      return
    }
    this.startRust(binary)
  }

  private startNodeOnly(): void {
    let worker: HostedWorkerThread
    try {
      worker = this.spawnNode()
    } catch (error) {
      this.emit('error', asError(error))
      this.emitExitOnce(1)
      return
    }
    this.node = worker
    this.applyRef(worker)
    worker.on('message', (msg: unknown, release?: () => void) => this.emit('message', msg, release))
    worker.on('error', (error: unknown) => this.emit('error', error))
    worker.once('exit', (code: number) => {
      this.node = null
      this.emitExitOnce(code)
    })
    for (const msg of this.queuedBeforeReady.splice(0)) {
      worker.postMessage(msg)
    }
  }

  private startRust(binary: string): void {
    let child: RustReaderChildProcess
    try {
      child = this.spawnChild(binary, this.workerData)
    } catch {
      this.failRustStart(null)
      return
    }
    this.rust = child
    this.applyRef(child)
    child.stderr?.on('data', (chunk: Buffer) =>
      console.error('[Orca chat reader]', String(chunk).trimEnd())
    )
    const readyDeadline = setTimeout(() => {
      if (!this.rustReady) {
        this.failRustStart(child)
      }
    }, RUST_READY_MS)
    unrefTimer(readyDeadline)
    child.on('message', (raw: unknown) => {
      // A reader given up on may still answer late.
      if (this.rust === child) {
        this.onRustMessage(child, raw)
      }
    })
    child.on('error', (error) => {
      if (this.rustReady) {
        if (!this.terminating) {
          this.emit('error', error)
        }
        return
      }
      this.failRustStart(child)
    })
    child.once('exit', (code) => {
      if (this.rust !== child) {
        return
      }
      this.rust = null
      if (this.terminating) {
        return
      }
      if (!this.rustReady) {
        this.failRustStart(null)
        return
      }
      this.emitExitOnce(code ?? 1)
      void this.node?.terminate().catch(() => 1)
    })
  }

  private failRustStart(child: RustReaderChildProcess | null): void {
    if (this.terminating || this.rustFailed) {
      return
    }
    this.rustFailed = true
    if (child && this.rust === child) {
      this.rust = null
      void this.stopChild(child).catch(() => {})
    }
    this.onRustStartFailed()
    this.startNodeOnly()
  }

  private onRustMessage(child: RustReaderChildProcess, raw: unknown): void {
    if (this.terminating || !isJournalReply(raw)) {
      return
    }
    if (raw.type === 'ready') {
      this.rustReady = true
      this.emit('message', raw)
      for (const msg of this.queuedBeforeReady.splice(0)) {
        this.sendToRust(msg)
      }
      return
    }
    if (!this.rustReady && raw.type === 'failed') {
      this.failRustStart(child)
      return
    }
    this.emit('message', raw)
  }

  private sendToRust(message: unknown): void {
    if (needsNode(message)) {
      this.nodeSidecar()?.postMessage(message)
      return
    }
    if (!this.rust || !this.rust.connected || !isSerializable(message)) {
      return
    }
    try {
      this.rust.send(message)
    } catch (error) {
      if (!this.terminating) {
        this.emit('error', asError(error))
      }
    }
  }

  private nodeSidecar(): HostedWorkerThread | null {
    if (this.node) {
      return this.node
    }
    let worker: HostedWorkerThread
    try {
      worker = this.spawnNode()
    } catch (error) {
      this.emit('error', asError(error))
      return null
    }
    this.node = worker
    this.applyRef(worker)
    worker.on('message', (msg: unknown, release?: () => void) => {
      // The slot already heard 'ready' from Rust.
      if (!isJournalReply(msg) || msg.type !== 'ready') {
        this.emit('message', msg, release)
      }
    })
    worker.on('error', (error: unknown) => this.emit('error', error))
    worker.once('exit', (code: number) => {
      this.node = null
      if (!this.terminating) {
        // Its pending reads are lost, so retire the whole reader.
        if (this.rust) {
          void this.stopChild(this.rust)
        }
        this.emitExitOnce(code)
      }
    })
    return worker
  }

  private applyRef(target: Pick<HostedWorkerThread, 'ref' | 'unref'>): void {
    if (this.refRequested === false) {
      target.unref()
    } else if (this.refRequested === true) {
      target.ref()
    }
  }

  private emitExitOnce(code: number): void {
    if (this.exitedEmitted) {
      return
    }
    this.exitedEmitted = true
    this.emit('exit', code)
    this.exitPromise.resolve(code)
  }
}
