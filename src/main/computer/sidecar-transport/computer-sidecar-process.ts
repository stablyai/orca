import type { ChildProcess } from 'node:child_process'
import { access } from 'node:fs/promises'
import { isBunAotExecutable } from '../../../shared/runtime/bun-compiled-executable'
import type { HelperExit } from '../../bun-runtime/bun-aot-helper-session-health'
import { RuntimeClientError } from '../runtime-client-error'
import { forwardComputerBatchStep } from '../batch/computer-batch-step-events'
import { isSidecarResponse, type SidecarGates } from './computer-sidecar-response'
import { isComputerSidecarDiagnostic, logComputerDiagnostic } from './computer-sidecar-diagnostics'
import {
  isUnauthorizedPeerError,
  trackComputerSidecarStartup,
  type ComputerSidecarHealth
} from './computer-sidecar-health'
import { startComputerSidecarChild } from './computer-sidecar-launch'
import { resolveComputerSidecarRuntime } from './computer-sidecar-runtime-exec'

export type ComputerSidecarMethod =
  | 'capabilities'
  | 'listApps'
  | 'launchApp'
  | 'listWindows'
  | 'getAppState'
  | 'click'
  | 'performSecondaryAction'
  | 'scroll'
  | 'drag'
  | 'typeText'
  | 'pressKey'
  | 'hotkey'
  | 'pasteText'
  | 'setValue'
  | 'runSteps'
  | 'cancelRun'

type ComputerSidecarRequest = { id: number; method: ComputerSidecarMethod; params: unknown }

type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const REQUEST_TIMEOUT_MS = 60_000
const IDLE_SHUTDOWN_MS = 2 * 60_000

// Suppress stale child errors without retaining the owner or crashing the process.
function ignoreStaleChildError(): void {}

export function computerSidecarMissingMessage(entryPath: string): string {
  return `Computer use isn't available on this host: its Orca install has no computer-use sidecar (${entryPath}). On an Orca server installed before computer use shipped with it, update or reprovision the server.`
}

export class ComputerSidecarProcess {
  private child: ChildProcess | null = null
  private childListenerCleanup: (() => void) | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private queueTail: Promise<void> | null = null
  private queueGeneration = 0
  /** True while a desktop Bun child has not answered yet, so Electron can still take over from it. */
  private unprovenBunChild = false
  private avoidDesktopBunRuntime = false
  private health: ComputerSidecarHealth | null = null

  constructor(private readonly entryPath: string) {}

  call(method: ComputerSidecarMethod, params: unknown, gates?: SidecarGates): Promise<unknown> {
    this.clearIdleTimer()
    const generation = this.queueGeneration
    const run = async () => {
      await gates?.admit?.()
      if (generation !== this.queueGeneration) {
        throw new RuntimeClientError(
          'accessibility_error',
          'computer sidecar queue was invalidated; retry the computer-use request'
        )
      }
      return this.sendWithElectronFallback(method, params, gates?.beforeSend)
    }
    const result = this.queueTail ? this.queueTail.then(run, run) : run()
    const tail = result.then(
      () => undefined,
      () => undefined
    )
    this.queueTail = tail
    void tail.finally(() => {
      if (this.queueTail === tail) {
        this.queueTail = null
        this.scheduleIdleShutdown()
      }
    })
    return result
  }

  /** Skips the queue, which the batch being stopped holds. Null when no sidecar runs, so nothing can be running. */
  callStop(params: unknown): Promise<unknown> | null {
    return this.child && !this.child.killed ? this.send('cancelRun', params) : null
  }

  private async sendWithElectronFallback(
    method: ComputerSidecarMethod,
    params: unknown,
    beforeSend?: () => void
  ): Promise<unknown> {
    try {
      return await this.send(method, params, beforeSend)
    } catch (error) {
      if (!this.unprovenBunChild || !isUnauthorizedPeerError(error)) {
        throw error
      }
      // The helper refuses a peer before running anything, so resending cannot repeat an action.
      const refused = this.child
      this.cleanupActiveChildListeners()
      this.child = null
      this.recordSidecarFailure('peer_refused')
      refused?.kill('SIGTERM')
      return await this.send(method, params, beforeSend)
    }
  }

  private recordSidecarFailure(reason: string, exit?: HelperExit): void {
    this.health?.recordExit(exit)
    if (this.unprovenBunChild) {
      this.health?.recordFallback(reason, exit?.code)
      this.unprovenBunChild = false
      this.avoidDesktopBunRuntime = true
    }
  }

  private async send(
    method: ComputerSidecarMethod,
    params: unknown,
    beforeSend?: () => void
  ): Promise<unknown> {
    const child = await this.ensureStarted()
    // Why after startup: a stop that came while no sidecar ran had nobody to tell, so only this check can honor it.
    beforeSend?.()
    if (!child.send) {
      const error = new RuntimeClientError(
        'accessibility_error',
        'computer sidecar IPC is unavailable'
      )
      this.failActiveChild(child, error)
      throw error
    }
    const id = this.nextId++
    const request: ComputerSidecarRequest = { id, method, params }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.recordSidecarFailure('startup_timeout')
        this.shutdown()
        reject(new RuntimeClientError('action_timeout', `computer sidecar ${method} timed out`))
      }, REQUEST_TIMEOUT_MS)

      this.pending.set(id, { resolve, reject, timer })
      child.send(request, (error) => {
        if (!error) {
          return
        }
        const wrapped = new RuntimeClientError('accessibility_error', error.message)
        if (this.child === child) {
          this.failActiveChild(child, wrapped)
          return
        }
        clearTimeout(timer)
        this.pending.delete(id)
        reject(wrapped)
      })
    })
  }

  shutdown(): void {
    this.clearIdleTimer()
    const child = this.child
    this.child = null
    this.queueGeneration++
    this.cleanupActiveChildListeners()
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new RuntimeClientError('accessibility_error', 'computer sidecar shut down'))
      this.pending.delete(id)
    }
    child?.kill('SIGTERM')
  }

  private async ensureStarted(): Promise<ChildProcess> {
    if (this.child && !this.child.killed) {
      return this.child
    }
    this.cleanupActiveChildListeners()
    this.child = null
    const runtime = this.avoidDesktopBunRuntime ? null : await resolveComputerSidecarRuntime()
    if (!runtime) {
      // Report the missing entry path before fork reduces it to an opaque exit code.
      try {
        await access(this.entryPath)
      } catch {
        throw new RuntimeClientError(
          'unsupported_capability',
          computerSidecarMissingMessage(this.entryPath)
        )
      }
    }

    const child = startComputerSidecarChild(this.entryPath, runtime)

    const onMessage = (message: unknown) => {
      if (this.child === child) {
        this.handleMessage(message)
      }
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
      this.handleExit(child, code, signal)
    const onError = (error: Error) => this.handleError(child, error)

    child.on('message', onMessage)
    child.on('exit', onExit)
    child.on('error', onError)
    this.childListenerCleanup = () => {
      child.off('message', onMessage)
      child.off('exit', onExit)
      child.off('error', onError)
      child.off('error', ignoreStaleChildError)
      child.on('error', ignoreStaleChildError)
    }
    this.child = child
    this.health = trackComputerSidecarStartup(runtime !== null, child)
    this.unprovenBunChild = runtime !== null && !isBunAotExecutable()
    return child
  }

  private handleMessage(message: unknown): void {
    if (isComputerSidecarDiagnostic(message)) {
      logComputerDiagnostic(message.message)
      return
    }
    if (forwardComputerBatchStep(message) || !isSidecarResponse(message)) {
      return
    }
    const pending = this.pending.get(message.id)
    if (!pending) {
      return
    }
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    if (message.ok) {
      this.unprovenBunChild = false
      this.health?.markAnswered()
      pending.resolve(message.result)
      return
    }
    const error = new RuntimeClientError(message.error.code, message.error.message)
    // A sidecar that cannot reach its provider has not started usefully.
    if (error.code !== 'unsupported_capability' && !isUnauthorizedPeerError(error)) {
      this.health?.markAnswered()
    }
    pending.reject(error)
  }

  private handleExit(
    child: ChildProcess,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    // Ignore stale exits so they cannot reject the replacement's requests.
    if (this.child !== child) {
      return
    }
    this.cleanupActiveChildListeners()
    this.child = null
    this.recordSidecarFailure('exit_before_ready', { code, signal })
    this.queueGeneration++
    const detail = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
    const error = new RuntimeClientError(
      'accessibility_error',
      `computer sidecar exited with ${detail}`
    )
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  private handleError(child: ChildProcess, error: Error): void {
    // Ignore late errors from a replaced sidecar.
    if (this.child !== child) {
      return
    }
    // Restart on the next request after an active transport failure.
    this.failActiveChild(child, new RuntimeClientError('accessibility_error', error.message))
  }

  private failActiveChild(child: ChildProcess, error: RuntimeClientError): void {
    this.cleanupActiveChildListeners()
    this.child = null
    this.recordSidecarFailure(child.pid === undefined ? 'spawn_error' : 'ipc_error')
    this.queueGeneration++
    child.kill('SIGTERM')
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  private cleanupActiveChildListeners(): void {
    this.clearIdleTimer()
    const cleanup = this.childListenerCleanup
    this.childListenerCleanup = null
    cleanup?.()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleShutdown(): void {
    this.clearIdleTimer()
    if (!this.child || this.pending.size > 0 || this.queueTail !== null) {
      return
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.child && this.pending.size === 0 && this.queueTail === null) {
        this.shutdown()
      }
    }, IDLE_SHUTDOWN_MS)
    this.idleTimer.unref()
  }
}
