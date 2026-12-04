import { createAbortError } from './abort-error'
import { HOSTED_COMMAND_CLEANUP_MS, type HostedCommandRequest } from './hosted-command-protocol'
import type { HostedCommandEvent, HostedCommandMessage } from './hosted-command-protocol'

const START_MS = 4_000
const IDLE_MS = 45_000
const MAX_REPLIES_BYTES = 128 * 1024 * 1024
const MAX_IN_FLIGHT = 16

type HostTransport = {
  postMessage(message: HostedCommandMessage): void
  kill(): boolean
  once(event: 'spawn' | 'exit', listener: () => void): unknown
  on(event: 'message', listener: (event: HostedCommandEvent) => void): unknown
  on(event: 'error', listener: (error: unknown) => void): unknown
}

type Result = { stdout: string | Buffer; stderr: string | Buffer }
type RunOptions = {
  signal?: AbortSignal
  onChildTerminated?: () => void
  onWorkerLost?: () => void
  createTimeoutError?: () => Error
}
type PendingRead = {
  receive(event: Extract<HostedCommandEvent, { type: 'result' }>): void
  terminate(): void
  fail(): void
}

type Host = { transport: HostTransport; ready: boolean; timer?: ReturnType<typeof setTimeout> }

/** Each request owns its native command until the outcome and owner close have both arrived. */
export class HostedCommandClient {
  private host?: Host
  private retryAt = 0
  private retryMs = 1_000
  private queuedBytes = 0
  private nextId = 1
  private stopped = false
  private readonly pending = new Map<number, PendingRead>()

  constructor(private readonly start: () => HostTransport) {}

  run(spec: Omit<HostedCommandRequest, 'id'>, options: RunOptions): Promise<Result> | undefined {
    const bytes = 2 * spec.maxBuffer
    if (
      this.stopped ||
      this.pending.size >= MAX_IN_FLIGHT ||
      this.queuedBytes + bytes > MAX_REPLIES_BYTES ||
      options.signal?.aborted
    ) {
      return undefined
    }
    const host = this.host ?? this.boot()
    if (!host?.ready) {
      return undefined
    }
    clearTimeout(host.timer)
    const id = this.nextId++
    const result = Promise.withResolvers<Result>()
    const timeoutError = (): Error =>
      options.createTimeoutError?.() ?? new Error(`${spec.command} timed out.`)
    const failed = (): Error => new Error(`${spec.command} command host stopped before replying.`)
    let done = false
    let ended = false
    const cleanupWatchdog = (): ReturnType<typeof setTimeout> =>
      setTimeout(() => this.retire(host, true), HOSTED_COMMAND_CLEANUP_MS)
    const release = (): void => {
      if (ended && done && this.pending.delete(id)) {
        clearTimeout(watchdog)
        options.signal?.removeEventListener('abort', cancel)
        this.queuedBytes -= bytes
        options.onChildTerminated?.()
        this.scheduleIdle(host)
      }
    }
    const stop = (error: Error): void => {
      if (done) {
        return
      }
      done = true
      const empty = spec.encoding === 'buffer' ? Buffer.alloc(0) : ''
      result.reject(Object.assign(error, { stdout: empty, stderr: empty }))
      clearTimeout(watchdog)
      watchdog = cleanupWatchdog()
      release()
      if (ended) {
        return
      }
      try {
        host.transport.postMessage({ type: 'cancel', id })
      } catch {
        this.retire(host, true)
      }
    }
    let watchdog = setTimeout(() => stop(timeoutError()), spec.timeout)
    const cancel = (): void => stop(createAbortError())
    this.queuedBytes += bytes
    this.pending.set(id, {
      receive: (event) => {
        if (done) {
          if (event.terminated) {
            ended = true
            release()
          }
          return
        }
        done = true
        ended ||= event.terminated === true
        const { stdout, stderr } = event.output
        const output = {
          stdout: typeof stdout === 'string' ? stdout : Buffer.from(stdout),
          stderr: typeof stderr === 'string' ? stderr : Buffer.from(stderr)
        }
        const error =
          event.stopped === 'abort' || options.signal?.aborted
            ? createAbortError()
            : event.stopped === 'timeout'
              ? timeoutError()
              : event.error && Object.assign(new Error(event.error.message), event.error)
        if (error) {
          result.reject(Object.assign(error, output))
        } else {
          result.resolve(output)
        }
        clearTimeout(watchdog)
        if (!ended) {
          watchdog = cleanupWatchdog()
        }
        release()
      },
      terminate() {
        if (!done) {
          result.reject(failed())
          done = true
        }
        ended = true
        release()
      },
      fail() {
        result.reject(options.signal?.aborted ? createAbortError() : failed())
        done = true
        ended = true
        options.onWorkerLost?.()
        release()
      }
    })
    options.signal?.addEventListener('abort', cancel, { once: true })
    try {
      host.transport.postMessage({ type: 'run', request: { ...spec, id } })
    } catch {
      this.retire(host, true)
    }
    return result.promise
  }

  close(): void {
    this.stopped = true
    if (this.host) {
      this.retire(this.host, false)
    }
  }

  private boot(): Host | undefined {
    if (Date.now() < this.retryAt) {
      return undefined
    }
    let transport: HostTransport
    try {
      transport = this.start()
    } catch {
      this.backOff()
      return undefined
    }
    const host: Host = { transport, ready: false }
    this.host = host
    host.timer = setTimeout(() => this.retire(host, true), START_MS)
    transport.on('message', (event) => {
      if (this.host !== host) {
        return
      }
      switch (event.type) {
        case 'ready':
          clearTimeout(host.timer)
          host.ready = true
          this.scheduleIdle(host)
          break
        case 'unavailable':
          this.retire(host, true)
          break
        case 'result':
          if (event.terminated) {
            this.retryMs = 1_000
          }
          this.pending.get(event.id)?.receive(event)
          break
        case 'terminated':
          this.retryMs = 1_000
          this.pending.get(event.id)?.terminate()
          break
      }
    })
    transport.on('error', () => this.retire(host, true))
    transport.once('exit', () => this.retire(host, true))
    return host
  }

  private scheduleIdle(host: Host): void {
    if (this.host === host && this.pending.size === 0) {
      clearTimeout(host.timer)
      host.timer = setTimeout(() => this.retire(host, false), IDLE_MS)
      host.timer.unref()
    }
  }

  private backOff(): void {
    this.retryAt = Date.now() + this.retryMs
    this.retryMs = Math.min(2 * this.retryMs, 60_000)
  }

  private retire(host: Host, failed: boolean): void {
    if (this.host !== host) {
      return
    }
    this.host = undefined
    clearTimeout(host.timer)
    if (failed) {
      this.backOff()
    }
    for (const read of this.pending.values()) {
      read.fail()
    }
    if (!host.transport.kill() && !host.ready) {
      host.transport.once('spawn', () => host.transport.kill())
    }
  }
}
