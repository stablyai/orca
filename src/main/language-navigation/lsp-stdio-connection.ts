import { spawnProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  abortSignalReason,
  throwIfSignalAborted
} from '../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { envWithoutAppImageRuntime } from '../pty/shell-startup/appimage-terminal-env'
import { buildPluginWorkerEnv } from '../plugins/workers/parent-process/plugin-worker-env'
import {
  createLanguageServerMessageReader,
  encodeLanguageServerMessage,
  type LanguageServerMessage,
  type LanguageServerParams,
  type LanguageServerResponse
} from './lsp-message-framing'

type PendingResponse = {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
}

export type LanguageServerRequestHandler = (method: string, params: unknown) => unknown

function isLanguageServerRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asLanguageServerRecord(value: unknown): Record<string, unknown> | undefined {
  return isLanguageServerRecord(value) ? value : undefined
}

export class LanguageServerTimeoutError extends Error {}

const SERVER_SHUTDOWN_TIMEOUT_MS = 1_000
const STDIN_DRAIN_TIMEOUT_MS = 5_000
const MAX_PENDING_WRITE_BYTES = 32 * 1024 * 1024

export class LanguageServerStdioConnection {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly exited: Promise<boolean>
  private readonly responses = new Map<number, PendingResponse>()
  private nextId = 0
  private failure?: Error
  private closing?: Promise<void>
  private drainTimer?: ReturnType<typeof setTimeout>

  constructor(
    program: string,
    args: readonly string[],
    cwd: string,
    private readonly handleServerRequest: LanguageServerRequestHandler,
    private readonly onFailure: (error: Error) => void,
    private readonly onNotification?: (method: string, params: unknown) => void
  ) {
    this.child = spawnProcess({
      program,
      args,
      cwd,
      env: buildPluginWorkerEnv(envWithoutAppImageRuntime(process.env)),
      detached: process.platform !== 'win32'
    })
    this.exited = new Promise((resolve) => this.child.once('close', () => resolve(true)))
    const receive = createLanguageServerMessageReader((value) => this.receive(value))
    this.child.stdout.on('data', (chunk: Buffer) => {
      if (!this.failure) {
        try {
          receive(chunk)
        } catch {
          this.fail(new Error('Invalid language server response'))
        }
      }
    })
    this.child.stderr.resume()
    this.child.stderr.on('error', () => undefined)
    this.child.stdout.on('end', () => this.fail(new Error('Language server closed its output')))
    this.child.on('error', (error) => this.fail(error))
    this.child.stdin.on('error', (error) => this.fail(error))
    this.child.stdin.on('drain', () => {
      clearTimeout(this.drainTimer)
      this.drainTimer = undefined
    })
    this.child.stdout.on('error', (error) => this.fail(error))
    this.child.once('exit', () => this.fail(new Error('Language server exited')))
  }

  request(
    method: string,
    params: LanguageServerParams | undefined,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown> {
    throwIfSignalAborted(signal)
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        this.responses.delete(id)
        signal?.removeEventListener('abort', onAbort)
        clearTimeout(timer)
      }
      const cancel = (error: Error): void => {
        finish()
        reject(error)
        if (!this.failure) {
          try {
            this.notify('$/cancelRequest', { id })
          } catch (reason) {
            this.fail(reason instanceof Error ? reason : new Error('Language server cancel failed'))
          }
        }
      }
      const onAbort = (): void => {
        if (signal) {
          cancel(abortSignalReason(signal))
        }
      }
      const timer = setTimeout(
        () => cancel(new LanguageServerTimeoutError(`Language server ${method} timed out`)),
        timeoutMs
      )
      timer.unref()
      signal?.addEventListener('abort', onAbort, { once: true })
      this.responses.set(id, {
        resolve: (result) => {
          finish()
          resolve(result)
        },
        reject: (error) => {
          finish()
          reject(error)
        }
      })
      try {
        this.write({ id, method, params })
      } catch (error) {
        finish()
        reject(error)
      }
    })
  }

  notify(method: string, params?: LanguageServerParams): void {
    this.write({ method, params })
  }

  close(graceful: boolean): Promise<void> {
    this.closing ??= this.closeProcess(graceful)
    return this.closing
  }

  private async closeProcess(graceful: boolean): Promise<void> {
    if (graceful && !this.failure) {
      try {
        await this.request('shutdown', undefined, SERVER_SHUTDOWN_TIMEOUT_MS)
        this.notify('exit')
      } catch {
        // A server that cannot complete shutdown still needs its child processes reaped.
      }
      this.child.stdin.end()
      if (await withTimeout(this.exited, SERVER_SHUTDOWN_TIMEOUT_MS, false)) {
        return
      }
    }
    await forceTerminateProcessTree(this.child)
    this.child.stdin.destroy()
    this.child.stdout.destroy()
    this.child.stderr.destroy()
  }

  private write(message: LanguageServerMessage): void {
    if (this.failure) {
      throw this.failure
    }
    const frame = encodeLanguageServerMessage(message)
    const { stdin } = this.child
    if (stdin.writableLength + frame.length > MAX_PENDING_WRITE_BYTES) {
      const error = new Error('Language server input exceeds the pending write limit')
      this.fail(error)
      throw error
    }
    if (!stdin.write(frame) && !this.drainTimer) {
      this.drainTimer = setTimeout(
        () => this.fail(new Error('Language server input did not drain')),
        STDIN_DRAIN_TIMEOUT_MS
      )
      this.drainTimer.unref()
    }
  }

  private fail(error: Error): void {
    if (this.failure) {
      return
    }
    this.failure = error
    clearTimeout(this.drainTimer)
    this.child.stdin.destroy()
    for (const response of this.responses.values()) {
      response.reject(error)
    }
    this.onFailure(error)
  }

  private receive(input: unknown): void {
    const message = asLanguageServerRecord(input)
    if (message?.jsonrpc !== '2.0') {
      throw new Error('Invalid language server JSON-RPC version')
    }
    const { id, method, params } = message
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') {
        void this.answer(id, method, params).catch((error: unknown) => {
          this.fail(error instanceof Error ? error : new Error('Language server reply failed'))
        })
      } else {
        this.onNotification?.(method, params)
      }
      return
    }
    if (typeof id !== 'number') {
      return
    }
    const pending = this.responses.get(id)
    if (message.error) {
      const code = asLanguageServerRecord(message.error)?.code
      pending?.reject(new Error(`Language server request failed (${String(code ?? 'unknown')})`))
    } else {
      pending?.resolve(message.result)
    }
  }

  private async answer(id: string | number, method: string, params: unknown): Promise<void> {
    let response: LanguageServerResponse
    try {
      const result = await this.handleServerRequest(method, params)
      response =
        result === undefined
          ? { id, error: { code: -32601, message: 'Method not found' } }
          : { id, result }
    } catch {
      response = { id, error: { code: -32602, message: 'Invalid language server request' } }
    }
    if (!this.failure) {
      this.write(response)
    }
  }
}
