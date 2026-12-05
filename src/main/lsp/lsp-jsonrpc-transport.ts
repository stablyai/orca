import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  encodeJsonRpcMessage,
  JsonRpcFrameDecoder,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse
} from './lsp-jsonrpc-framing'
import { spawnLspProcess } from './lsp-process-spawn'
import { terminateLspProcess, type LspTeardownResult } from './lsp-process-teardown'
import { LspStderrTail, LspTransportExitError } from './lsp-startup-failure'

export type { JsonRpcId, JsonRpcNotification, JsonRpcRequest, JsonRpcResponse }

type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type LspJsonRpcTransportOptions = {
  command: string
  args: readonly string[]
  cwd: string
  label: string
  onRequest: (message: JsonRpcRequest) => void
  onNotification: (message: JsonRpcNotification) => void
}

const DEFAULT_REQUEST_TIMEOUT_MS = 8_000
const SHUTDOWN_REQUEST_TIMEOUT_MS = 1_500
const STDERR_FLUSH_GRACE_MS = 100
// A broken stdin pipe usually means the server is exiting; give the exit a moment to explain why.
const STDIN_ERROR_EXIT_GRACE_MS = 500

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/** Disable Windows cmd.exe/CreateProcess cwd executable lookup so batch launchers stay on PATH. */
export function lspSpawnEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (platform !== 'win32') {
    return baseEnv
  }
  const filtered = Object.entries(baseEnv).filter(
    ([key]) => key.toLowerCase() !== 'nodefaultcurrentdirectoryinexepath'
  )
  return { ...Object.fromEntries(filtered), NoDefaultCurrentDirectoryInExePath: '1' }
}

export class LspJsonRpcTransport {
  private readonly command: string
  private readonly args: readonly string[]
  private readonly cwd: string
  private readonly label: string
  private readonly onRequest: (message: JsonRpcRequest) => void
  private readonly onNotification: (message: JsonRpcNotification) => void
  private readonly decoder = new JsonRpcFrameDecoder()
  private child: ChildProcessWithoutNullStreams | null = null
  private windowsJob: ReturnType<typeof spawnLspProcess>['job'] = null
  private nextRequestId = 1
  private pending = new Map<number, PendingRequest>()
  private disposed = false
  private disposePromise: Promise<LspTeardownResult> | null = null
  private requestCount = 0
  private notificationCount = 0
  private readonly stderrTail = new LspStderrTail()
  private exitSettled = false

  constructor(options: LspJsonRpcTransportOptions) {
    this.command = options.command
    this.args = options.args
    this.cwd = options.cwd
    this.label = options.label
    this.onRequest = options.onRequest
    this.onNotification = options.onNotification
  }

  isDisposed(): boolean {
    return (
      this.disposed ||
      (this.child !== null && (this.child.exitCode !== null || this.child.signalCode !== null))
    )
  }

  getMessageCounts(): { requestCount: number; notificationCount: number } {
    return { requestCount: this.requestCount, notificationCount: this.notificationCount }
  }

  start(): void {
    const { child, job } = spawnLspProcess({
      program: this.command,
      args: this.args,
      cwd: this.cwd,
      env: lspSpawnEnv(),
      // Own POSIX process group so forced disposal takes launcher descendants (e.g. jdtls) too.
      detached: process.platform !== 'win32',
      timeoutMs: null
    })
    this.child = child
    this.windowsJob = job

    child.stdout.on('data', (chunk: Buffer) => {
      this.decoder.push(chunk, (message) => this.handleMessage(message))
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = this.stderrTail.push(chunk).trim()
      if (text) {
        console.debug(`[lsp:${this.label}] ${text}`)
      }
    })
    child.stderr.on('end', () => this.stderrTail.flush())
    // Named-pipe stdio (Windows suspended start) can reset when the job ends; never let it throw.
    child.stdout.on('error', (error) => this.failAfterExitGrace(error))
    child.stderr.on('error', (error) => this.failAfterExitGrace(error))
    child.on('error', (error) => {
      if (child.pid === undefined) {
        // Spawn failed: there is no process left to shut down.
        this.child = null
      }
      this.fail(error)
    })
    child.stdin.on('error', (error) => this.failAfterExitGrace(error))
    child.on('exit', (code, signal) => {
      this.disposed = true
      let flushTimer: ReturnType<typeof setTimeout> | undefined
      const finish = (): void => {
        if (this.exitSettled) {
          return
        }
        this.exitSettled = true
        clearTimeout(flushTimer)
        this.stderrTail.flush()
        this.fail(
          new LspTransportExitError({
            command: this.command,
            exitCode: code,
            signal,
            stdoutOutput: this.decoder.getNonProtocolOutput(),
            lastStderrLine: this.stderrTail.getLastLine()
          })
        )
      }
      const streamsEnded = (): boolean =>
        (child.stderr.readableEnded || child.stderr.destroyed) &&
        (child.stdout.readableEnded || child.stdout.destroyed)
      if (streamsEnded()) {
        finish()
        return
      }
      const maybeFinish = (): void => {
        if (streamsEnded()) {
          finish()
        }
      }
      flushTimer = setTimeout(finish, STDERR_FLUSH_GRACE_MS)
      flushTimer.unref?.()
      child.stderr.once('end', maybeFinish)
      child.stdout.once('end', maybeFinish)
      child.once('close', finish)
    })
  }

  request(
    method: string,
    params?: unknown,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  ): Promise<unknown> {
    if (!this.child || this.disposed) {
      return Promise.reject(new Error('LSP session is not running'))
    }
    const id = this.nextRequestId++
    const message: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {})
    }
    this.requestCount++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        if (method !== 'shutdown' && method !== 'initialize') {
          try {
            this.notify('$/cancelRequest', { id })
          } catch {
            // Best-effort cancellation; timeout still propagates.
          }
        }
        reject(new Error(`LSP request timed out: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.writeMessage(message)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(toError(error))
      }
    })
  }

  notify(method: string, params?: unknown): void {
    if (!this.child || this.disposed) {
      return
    }
    this.notificationCount++
    this.writeMessage({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {})
    })
  }

  respond(id: JsonRpcId, result: unknown): void {
    const response: JsonRpcResponse = { jsonrpc: '2.0', id, result }
    this.writeMessage(response)
  }

  /** Resolves 'unverified' when part of the server's process tree may have outlived it. */
  dispose(): Promise<LspTeardownResult> {
    if (this.disposePromise) {
      return this.disposePromise
    }
    this.disposePromise = this.runDispose()
    return this.disposePromise
  }

  private async runDispose(): Promise<LspTeardownResult> {
    // A failed or exited transport stops taking requests but still owns its process until reaped.
    const canShutDown = !this.disposed
    this.rejectPending(new Error('LSP session disposed'))
    const child = this.child
    if (!child) {
      this.disposed = true
      return 'contained'
    }
    try {
      if (canShutDown) {
        await this.request('shutdown', null, SHUTDOWN_REQUEST_TIMEOUT_MS)
        this.notify('exit')
      }
    } catch {
      // Shutdown is best-effort; a timed-out server still needs process cleanup.
    } finally {
      this.disposed = true
      // Close stdin so batch wrappers with trailing `pause` (e.g. jdtls.bat) receive EOF and exit.
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end()
      }
    }
    const result = await terminateLspProcess(child, this.windowsJob)
    if (result === 'unverified') {
      console.warn(`[lsp:${this.label}] could not confirm that the server's processes exited`)
    }
    return result
  }

  private writeMessage(message: JsonRpcMessage): void {
    const child = this.child
    if (!child || this.disposed || child.stdin.destroyed || !child.stdin.writable) {
      throw new Error('LSP session is not running')
    }
    child.stdin.write(encodeJsonRpcMessage(message))
  }

  /** Stops new requests and rejects pending ones; dispose() still owns process cleanup. */
  private fail(error: Error): void {
    this.disposed = true
    this.rejectPending(error)
  }

  private failAfterExitGrace(error: Error): void {
    this.disposed = true
    // Prefer the exit error so startup classification (e.g. Lombok fallback) sees why the server died.
    const timer = setTimeout(() => {
      if (!this.exitSettled) {
        this.rejectPending(error)
      }
    }, STDIN_ERROR_EXIT_GRACE_MS)
    timer.unref?.()
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private handleMessage(message: JsonRpcMessage): void {
    if ('id' in message && !('method' in message)) {
      if (typeof message.id !== 'number') {
        return
      }
      const pending = this.pending.get(message.id)
      if (!pending) {
        return
      }
      clearTimeout(pending.timer)
      this.pending.delete(message.id)
      if (message.error) {
        pending.reject(new Error(message.error.message))
      } else {
        pending.resolve(message.result ?? null)
      }
      return
    }
    if ('id' in message && 'method' in message) {
      this.onRequest(message)
      return
    }
    if ('method' in message) {
      this.onNotification(message)
    }
  }
}
