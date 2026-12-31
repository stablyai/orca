// Direct NDJSON JSON-RPC 2.0 connection to `muse serve` over ManagedProviderProcess.

import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '#shared/agent-session/agent-session-attachments'
import { errorMessage } from '#shared/errors/error-message'
import {
  createIncrementalNdjsonFramer,
  encodeNdjson
} from '#shared/json-stream/main-process-ndjson-framer'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess,
  type ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../../provider-process/provider-child'
import type { ProviderProcessCloseOptions } from '../../provider-process/provider-process-close'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { ProviderOutputEnd } from '../../provider-process/provider-output-end'
import { ProviderStdioWriteQueue } from '../../provider-process/provider-stdio-write-queue'
import {
  MspConnectionClosedError,
  MspRpcError,
  MspTimeoutError,
  mintMspCommandId,
  mspInitializeResultSchema,
  mspRpcEnvelopeSchema,
  type MspInitializeResult
} from './msp-protocol'

const BASE_MAX_LINE_BYTES = 16 * 1024 * 1024
const BASE_MAX_QUEUED_WRITE_BYTES = 8 * 1024 * 1024
// Match Pi RPC framing: a turn carrying up to 64 MiB of raw images expands 4/3 in base64 plus JSON envelope.
const MSP_MAX_LINE_BYTES =
  BASE_MAX_LINE_BYTES +
  Math.ceil(AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES / 3) * 4 +
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT * 128 +
  1024
const MSP_MAX_QUEUED_WRITE_BYTES = BASE_MAX_QUEUED_WRITE_BYTES + MSP_MAX_LINE_BYTES
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const MAX_PENDING_REQUESTS = 256

type MspRequestContext = {
  id: string | number
  signal: AbortSignal
}

export type MspConnectionHandlers = {
  onRequest?: (method: string, params: unknown, context: MspRequestContext) => unknown
  onNotification?: (method: string, params: unknown) => void
  onDiagnostic?: (message: string) => void
  onClose?: (error: Error) => void
  onExit?: (error: Error, info: { expected: boolean; exit: ProviderProcessExit }) => void
}

type MspHandshakeOptions = {
  clientName?: string
  clientVersion?: string
  experimentalApi?: boolean
  userInputDialogs?: boolean
  requestedCapabilities?: readonly string[]
  timeoutMs?: number
  signal?: AbortSignal
}

export type MspRequestOptions = {
  timeoutMs?: number
  signal?: AbortSignal
  /** Invoked synchronously once pre-write validation passes and the frame is handed to stdio. */
  onWrite?: () => void
}

type PendingCall = {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
  cleanupAbort?: () => void
}

export type MspConnection = {
  readonly closed: boolean
  readonly pid: number | undefined
  readonly spawned: Promise<void>
  readonly process: ManagedProviderProcess | null
  readonly initializeResult: MspInitializeResult | null
  readonly grantedCapabilities: ReadonlySet<string>
  readonly experimentalApi: boolean
  initialize(options?: MspHandshakeOptions): Promise<MspInitializeResult>
  request<T = unknown>(method: string, params?: unknown, options?: MspRequestOptions): Promise<T>
  command<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: MspRequestOptions & { commandId?: string }
  ): Promise<{ commandId: string; result: T }>
  notify(method: string, params?: unknown): Promise<void>
  pauseReading(): void
  resumeReading(): void
  close(
    expected?: boolean,
    options?: ProviderProcessCloseOptions
  ): Promise<ProviderProcessExit | null>
}

export class StdioMspConnection implements MspConnection {
  readonly process: ManagedProviderProcess
  readonly spawned: Promise<void>
  private readonly pending = new Map<number, PendingCall>()
  private readonly incomingControllers = new Map<string | number, AbortController>()
  private readonly writer: ProviderStdioWriteQueue
  private readonly framer: ReturnType<typeof createIncrementalNdjsonFramer>
  private readonly outputEnd: ProviderOutputEnd
  private nextId = 1
  private terminalError?: Error
  private expectedClose = false
  private closePromise: Promise<ProviderProcessExit | null> | null = null
  private _initializeResult: MspInitializeResult | null = null
  private _grantedCapabilities = new Set<string>()
  private _experimentalApi = false

  constructor(
    launch: ProviderProcessLaunch,
    private readonly handlers: MspConnectionHandlers = {}
  ) {
    this.process = spawnManagedProviderProcess(launch, { site: 'muse-msp' })
    this.spawned = awaitProviderChildSpawn(this.process.child)
    const { stdout, stdin } = this.process.child
    this.writer = new ProviderStdioWriteQueue(
      stdin,
      MSP_MAX_QUEUED_WRITE_BYTES,
      (error) => this.fail(error),
      {
        capacity: () => new Error('Muse MSP write queue capacity exceeded'),
        closed: () => new MspConnectionClosedError()
      }
    )
    this.framer = createIncrementalNdjsonFramer(
      (record) => this.handleRecord(record),
      (rejected) => {
        if (rejected.kind === 'line-too-long') {
          this.handlers.onDiagnostic?.(
            `Muse MSP dropped oversized line (${rejected.observedBytes}B)`
          )
        } else if (rejected.line.trim()) {
          this.handlers.onDiagnostic?.(`Muse MSP non-JSON stdout: ${rejected.line.slice(0, 200)}`)
        }
      },
      { maxLineBytes: MSP_MAX_LINE_BYTES }
    )
    stdout.setEncoding('utf8')
    stdout.on('data', this.onData)
    stdout.on('end', this.onInputEnd)
    stdout.on('close', this.onInputEnd)
    stdout.on('error', this.onInputError)
    this.outputEnd = new ProviderOutputEnd(
      stdin,
      (error) => this.fail(error),
      () => new MspConnectionClosedError()
    )
    this.process.onExit((exit) => {
      const error = this.buildExitError(exit)
      this.fail(error)
      this.handlers.onExit?.(error, { expected: this.expectedClose, exit })
    })
  }

  get closed(): boolean {
    return this.terminalError !== undefined
  }

  get pid(): number | undefined {
    return this.process.child.pid
  }

  get initializeResult(): MspInitializeResult | null {
    return this._initializeResult
  }

  get grantedCapabilities(): ReadonlySet<string> {
    return this._grantedCapabilities
  }

  get experimentalApi(): boolean {
    return this._experimentalApi
  }

  async initialize(options: MspHandshakeOptions = {}): Promise<MspInitializeResult> {
    const requestedCapabilities = options.requestedCapabilities ?? [
      'sessionMcp',
      'sessionRename',
      'userShell'
    ]
    const raw = await this.request(
      'initialize',
      {
        clientInfo: {
          name: options.clientName ?? 'orca',
          version: options.clientVersion ?? '1.0.0'
        },
        capabilities: {
          experimentalApi: options.experimentalApi ?? true,
          userInputDialogs: options.userInputDialogs ?? true,
          requestedCapabilities: [...requestedCapabilities]
        }
      },
      {
        timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {})
      }
    )
    const parsed = mspInitializeResultSchema.parse(raw)
    this._initializeResult = parsed
    this._grantedCapabilities = new Set(parsed.grantedCapabilities)
    this._experimentalApi = parsed.experimentalApi
    await this.notify('initialized', {})
    return parsed
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    options: MspRequestOptions = {}
  ): Promise<T> {
    if (this.terminalError ?? this.outputEnd.error) {
      return Promise.reject(this.terminalError ?? this.outputEnd.error)
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new Error('Muse MSP pending request capacity exceeded'))
    }
    if (options.signal?.aborted) {
      return Promise.reject(
        options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error(`Muse MSP request ${method} aborted`)
      )
    }
    const id = this.nextId++
    const payload =
      params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params }
    let line: string
    try {
      line = encodeNdjson(payload, MSP_MAX_LINE_BYTES)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    return new Promise<T>((resolve, reject) => {
      const entry: PendingCall = {
        method,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON-RPC callers parse or narrow generic T at the request boundary.
        resolve: (value) => resolve(value as T),
        reject
      }
      let written = false
      const writeAbort = new AbortController()
      const cancelQueuedWrite = (): void => {
        if (!written) {
          writeAbort.abort(new Error(`Muse MSP request ${method} cancelled before write`))
        }
      }
      const armTimer = (): void => {
        if (
          !(timeoutMs > 0 && Number.isFinite(timeoutMs)) ||
          this.pending.get(id) !== entry ||
          entry.timer !== undefined
        ) {
          return
        }
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) {
            return
          }
          entry.cleanupAbort?.()
          cancelQueuedWrite()
          reject(new MspTimeoutError(method, timeoutMs))
        }, timeoutMs)
        entry.timer.unref()
      }
      if (options.signal) {
        const onAbort = (): void => {
          if (!this.pending.delete(id)) {
            return
          }
          clearTimeout(entry.timer)
          cancelQueuedWrite()
          const reason = options.signal?.reason
          reject(reason instanceof Error ? reason : new Error(`Muse MSP request ${method} aborted`))
        }
        options.signal.addEventListener('abort', onAbort, { once: true })
        entry.cleanupAbort = () => options.signal?.removeEventListener('abort', onAbort)
      }
      this.pending.set(id, entry)
      if (this.pid === undefined && this.process.child.ready) {
        void this.spawned.then(armTimer)
      } else {
        armTimer()
      }
      void this.writer
        .write(line, writeAbort.signal, () => {
          written = true
          options.onWrite?.()
        })
        .catch((error) => {
          if (!this.pending.delete(id)) {
            return
          }
          clearTimeout(entry.timer)
          entry.cleanupAbort?.()
          reject(error instanceof Error ? error : new Error(String(error)))
        })
    })
  }

  async command<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: MspRequestOptions & { commandId?: string } = {}
  ): Promise<{ commandId: string; result: T }> {
    const commandId = options.commandId ?? mintMspCommandId()
    const result = await this.request<T>(method, { ...params, commandId }, options)
    return { commandId, result }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.terminalError ?? this.outputEnd.error) {
      return
    }
    const payload =
      params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }
    const line = encodeNdjson(payload, MSP_MAX_LINE_BYTES)
    await this.writer.write(line)
  }

  pauseReading(): void {
    this.process.child.stdout.pause()
  }

  resumeReading(): void {
    if (!this.closed) {
      this.process.child.stdout.resume()
    }
  }

  close(
    expected = true,
    options?: ProviderProcessCloseOptions
  ): Promise<ProviderProcessExit | null> {
    if (expected) {
      this.expectedClose = true
    }
    if (!this.closePromise) {
      this.closePromise = (async () => {
        this.fail(new MspConnectionClosedError(expected ? 'Muse MSP session closed' : undefined))
        try {
          await this.process.close(undefined, options)
        } catch {
          await this.process.terminateTree().catch(() => undefined)
        }
        return this.process.exitStatus
      })()
    }
    return this.closePromise
  }

  private readonly onData = (chunk: string): void => {
    this.framer.feed(chunk)
  }

  private readonly onInputEnd = (): void => {
    this.framer.takeTail()
    this.fail(new MspConnectionClosedError('Muse MSP stdout closed'))
  }

  private readonly onInputError = (error: Error): void => {
    this.fail(error)
  }

  private handleRecord(record: unknown): void {
    const parsed = mspRpcEnvelopeSchema.safeParse(record)
    if (!parsed.success) {
      this.handlers.onDiagnostic?.('Muse MSP ignored malformed JSON-RPC envelope')
      return
    }
    const frame = parsed.data
    const hasId = frame.id !== undefined && frame.id !== null
    const hasMethod = typeof frame.method === 'string' && frame.method.length > 0

    if (hasMethod && !hasId) {
      try {
        this.handlers.onNotification?.(frame.method!, frame.params)
      } catch (error) {
        this.handlers.onDiagnostic?.(
          `Muse MSP notification handler failed (${frame.method}): ${String(error)}`
        )
      }
      return
    }

    if (hasMethod && hasId) {
      this.handleIncomingRequest(frame.id!, frame.method!, frame.params)
      return
    }

    if (hasId && typeof frame.id === 'number') {
      const pending = this.pending.get(frame.id)
      if (!pending) {
        return
      }
      this.pending.delete(frame.id)
      clearTimeout(pending.timer)
      pending.cleanupAbort?.()
      if (frame.error) {
        pending.reject(new MspRpcError(frame.error.code, frame.error.message, frame.error.data))
      } else {
        pending.resolve(frame.result)
      }
    }
  }

  private handleIncomingRequest(id: string | number, method: string, params: unknown): void {
    const controller = new AbortController()
    this.incomingControllers.set(id, controller)
    const sendReply = (reply: Record<string, unknown>): void => {
      this.incomingControllers.delete(id)
      if (this.terminalError ?? this.outputEnd.error) {
        return
      }
      try {
        const line = encodeNdjson({ jsonrpc: '2.0', id, ...reply }, MSP_MAX_LINE_BYTES)
        void this.writer.write(line).catch(() => undefined)
      } catch (error) {
        this.handlers.onDiagnostic?.(`Muse MSP reply encode failed (${method}): ${String(error)}`)
      }
    }
    if (!this.handlers.onRequest) {
      sendReply({ error: { code: -32601, message: `Method not found: ${method}` } })
      return
    }
    Promise.resolve()
      .then(() => this.handlers.onRequest!(method, params, { id, signal: controller.signal }))
      .then(
        (result) => sendReply({ result: result ?? {} }),
        (error: unknown) => {
          if (error instanceof MspRpcError) {
            sendReply({
              error: {
                code: error.code,
                message: error.message,
                ...(error.data === undefined ? {} : { data: error.data })
              }
            })
            return
          }
          sendReply({
            error: {
              code: -32603,
              message: errorMessage(error)
            }
          })
        }
      )
  }

  private buildExitError(exit: ProviderProcessExit): Error {
    const tail = this.process.stderrTail().trim()
    const detail = tail ? `: ${tail.split('\n').slice(-3).join(' | ')}` : ''
    if (exit.code === 3) {
      return new Error(`Muse configuration or credentials could not be loaded (exit 3)${detail}`)
    }
    if (exit.code === 4) {
      return new Error(`Muse session lease unavailable (exit 4)${detail}`)
    }
    if (exit.code === 5) {
      return new Error(`Muse serve protocol unavailable in this CLI build (exit 5)${detail}`)
    }
    if (exit.signal) {
      return new Error(`Muse serve exited with signal ${exit.signal}${detail}`)
    }
    if (exit.code !== null && exit.code !== 0) {
      return new Error(`Muse serve exited with code ${exit.code}${detail}`)
    }
    return new MspConnectionClosedError('Muse serve exited')
  }

  private fail(error: Error): void {
    if (this.terminalError) {
      return
    }
    this.terminalError = error
    const { stdout } = this.process.child
    stdout.off('data', this.onData)
    stdout.off('end', this.onInputEnd)
    stdout.off('close', this.onInputEnd)
    stdout.off('error', this.onInputError)
    this.outputEnd.detach()
    for (const controller of this.incomingControllers.values()) {
      controller.abort(error)
    }
    this.incomingControllers.clear()
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.cleanupAbort?.()
      pending.reject(error)
    }
    this.pending.clear()
    this.handlers.onClose?.(error)
  }
}
