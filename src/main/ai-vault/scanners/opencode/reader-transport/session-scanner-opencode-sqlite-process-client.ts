import { EventEmitter } from 'node:events'
import { spawnProcess } from '@orca/process-host'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type { WorkerRequestTransport } from '../../../../worker-threads/worker-thread-transport'
import { closeWslProcessAfterEofGrace } from '../../../../wsl/execution/wsl-command-channel'
import { OpenCodeSqliteWorkerClient } from './session-scanner-opencode-sqlite-worker-client'
import {
  createOpenCodeSqliteLineDecoder,
  encodeOpenCodeSqliteFrame,
  OPENCODE_SQLITE_REQUEST_MAX_BYTES,
  OPENCODE_SQLITE_RESPONSE_MAX_BYTES
} from './session-scanner-opencode-sqlite-process-framing'

export type OpenCodeSqliteProcessOptions = {
  executable: string
  args: readonly string[]
  env?: NodeJS.ProcessEnv
  cwd?: string
  log?: (message: string) => void
  requestTimeoutMs?: number
  idleTeardownMs?: number
  beforeSpawn?: (signal: AbortSignal) => Promise<void>
  /** The child exited without being retired, e.g. its WSL distro stopped under it. */
  onUnexpectedExit?: (code: number | null) => void
  /** A request passed its time limit without an answer. */
  onOverdue?: () => void
}

// The caller's timer for the same limit starts a little before ours.
const TIMER_SLACK_MS = 100

function createProcessTransport(options: OpenCodeSqliteProcessOptions): WorkerRequestTransport {
  const child = spawnProcess({
    program: options.executable,
    args: options.args,
    env: options.env,
    cwd: options.cwd
  })
  const events = new EventEmitter()
  let retired = false
  let markdown: { id: unknown; parts: string[] } | undefined
  let deadline = Infinity
  const fault = (error: Error): void => {
    if (!retired) {
      events.emit('error', error)
    }
  }
  const decode = createOpenCodeSqliteLineDecoder(OPENCODE_SQLITE_RESPONSE_MAX_BYTES, (line) => {
    const response: unknown = JSON.parse(line)
    if (
      typeof response !== 'object' ||
      response === null ||
      !('id' in response) ||
      !Number.isSafeInteger(response.id) ||
      !('ok' in response) ||
      typeof response.ok !== 'boolean' ||
      (!response.ok && (!('error' in response) || typeof response.error !== 'string'))
    ) {
      throw new Error('Invalid OpenCode SQLite process response.')
    }
    if ('markdownChunk' in response) {
      if (
        !markdown ||
        response.id !== markdown.id ||
        !response.ok ||
        typeof response.markdownChunk !== 'string'
      ) {
        throw new Error('Unexpected SQLite conversation chunk.')
      }
      markdown.parts.push(response.markdownChunk)
      return
    }
    if (markdown && response.id === markdown.id) {
      const parts = markdown.parts
      markdown = undefined
      if (response.ok && parts.length) {
        if (!('value' in response) || typeof response.value !== 'string') {
          throw new Error('Incomplete SQLite conversation.')
        }
        parts.push(response.value)
        response.value = parts.join('')
      }
    }
    deadline = Infinity
    events.emit('message', response)
  })
  child.stdout.on('data', (chunk: Buffer) => {
    if (retired) {
      return
    }
    try {
      decode(chunk)
    } catch (error) {
      fault(error instanceof Error ? error : new Error(String(error)))
    }
  })
  // Diagnostics never share the framed response channel or accumulate in memory.
  child.stderr.resume()
  child.on('error', fault)
  child.stdin.on('error', fault)
  child.stdout.on('error', fault)
  child.stderr.on('error', fault)
  child.on('exit', (code) => {
    if (!retired) {
      options.onUnexpectedExit?.(code)
      events.emit('exit', code ?? 1)
    }
  })
  return Object.assign(events, {
    postMessage(request: unknown): void {
      if (retired || child.stdin.destroyed) {
        throw new Error('OpenCode SQLite reader process is unavailable.')
      }
      if (
        request &&
        typeof request === 'object' &&
        'kind' in request &&
        (request.kind === 'conversation-markdown' ||
          request.kind === 'codex-conversation-markdown' ||
          request.kind === 'imported-conversation-markdown') &&
        'id' in request
      ) {
        markdown = { id: request.id, parts: [] }
      }
      if (typeof request === 'object' && request !== null && 'timeoutMs' in request) {
        deadline = performance.now() + Number(request.timeoutMs)
      }
      child.stdin.write(encodeOpenCodeSqliteFrame(request, OPENCODE_SQLITE_REQUEST_MAX_BYTES))
    },
    unref(): void {
      child.unref()
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        if ('unref' in stream && typeof stream.unref === 'function') {
          stream.unref()
        }
      }
    },
    async terminate(): Promise<number> {
      if (!retired && performance.now() >= deadline - TIMER_SLACK_MS) {
        options.onOverdue?.()
      }
      retired = true
      // A launcher killed before its guest exits on EOF orphans the WSL session.
      closeWslProcessAfterEofGrace(child)
      return 0
    }
  })
}

export function createOpenCodeSqliteProcessClient(
  options: OpenCodeSqliteProcessOptions
): OpenCodeSqliteWorkerClient {
  return new OpenCodeSqliteWorkerClient({
    workerFactory: () =>
      options.beforeSpawn
        ? createAdmittedProcessTransport(options, options.beforeSpawn)
        : createProcessTransport(options),
    log: options.log,
    requestTimeoutMs: options.requestTimeoutMs,
    idleTeardownMs: options.idleTeardownMs
  })
}

/** Admission belongs to each process birth, including respawns queued after a failure. */
function createAdmittedProcessTransport(
  options: OpenCodeSqliteProcessOptions,
  admit: (signal: AbortSignal) => Promise<void>
): WorkerRequestTransport {
  const events = new EventEmitter()
  const controller = new AbortController()
  let transport: WorkerRequestTransport | undefined
  const ready = Promise.resolve().then(async () => {
    controller.signal.throwIfAborted()
    await waitForPromiseWithSignal(admit(controller.signal), controller.signal)
    controller.signal.throwIfAborted()
    transport = createProcessTransport(options)
    transport.on('message', (message) => events.emit('message', message))
    transport.on('error', (error) => events.emit('error', error))
    transport.on('exit', (code) => events.emit('exit', code))
    transport.unref()
    return transport
  })
  return Object.assign(events, {
    postMessage(request: unknown): void {
      void ready
        .then((processTransport) => {
          controller.signal.throwIfAborted()
          processTransport.postMessage(request)
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            events.emit('error', error instanceof Error ? error : new Error(String(error)))
          }
        })
    },
    unref(): void {},
    async terminate(): Promise<number> {
      controller.abort()
      transport?.removeAllListeners()
      return transport ? transport.terminate() : 0
    }
  })
}
