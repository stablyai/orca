import { spawnProcess } from '@topo/process-host'
import { forkProcess } from '@topo/process-host/fork-process'
import type { ChildProcess } from 'node:child_process'
import { access } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import { deleteEnvKeys, nodeModeEnv } from '../../../shared/runtime/install-sibling-require'
<<<<<<< HEAD
import { resolveDesktopBunAotRuntimePath } from '../../../shared/runtime/desktop-bun-aot-runtime'
import { buildTopoInternalChildArgs } from '../../../shared/runtime/topod-internal-child'
=======
import { buildOrcaInternalChildArgs } from '../../../shared/runtime/orcad-internal-child'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { RuntimeClientError } from '../runtime-client-error'
import { COMPUTER_SIDECAR_DEV_BUILD_ENV } from './computer-sidecar-dev-build-env'
import { isComputerSidecarDiagnostic, logComputerDiagnostic } from './computer-sidecar-diagnostics'
import { packagedProviderPathEnv } from './computer-sidecar-provider-path-env'
import { resolveComputerSidecarRuntimeExec } from './computer-sidecar-runtime-exec'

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

type ComputerSidecarRequest = {
  id: number
  method: ComputerSidecarMethod
  params: unknown
}

type ComputerSidecarResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { code: string; message: string } }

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
  return `Computer use isn't available on this host: its Topo install has no computer-use sidecar (${entryPath}). On a Topo server installed before computer use shipped with it, update or reprovision the server.`
}

export class ComputerSidecarProcess {
  private child: ChildProcess | null = null
  private childListenerCleanup: (() => void) | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private queueTail: Promise<void> | null = null
  private queueGeneration = 0

  constructor(private readonly entryPath: string) {}

  call(method: ComputerSidecarMethod, params: unknown): Promise<unknown> {
    this.clearIdleTimer()
    const generation = this.queueGeneration
    const run = () => {
      if (generation !== this.queueGeneration) {
        throw new RuntimeClientError(
          'accessibility_error',
          'computer sidecar queue was invalidated; retry the computer-use request'
        )
      }
      return this.send(method, params)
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

  private async send(method: ComputerSidecarMethod, params: unknown): Promise<unknown> {
    const child = await this.ensureStarted()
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
    const internalRuntimeExec = resolveComputerSidecarRuntimeExec()
    if (!internalRuntimeExec) {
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

    const baseEnv = {
      ...process.env,
      TOPO_COMPUTER_SIDECAR: '1',
      [COMPUTER_SIDECAR_DEV_BUILD_ENV]:
        hasAppEnvironment() && !getAppEnvironment().isPackaged() ? '1' : '0'
    }
    const child = internalRuntimeExec
      ? spawnProcess({
          program: internalRuntimeExec,
          args: buildTopoInternalChildArgs('computer-sidecar'),
          cwd: dirname(internalRuntimeExec),
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env: (() => {
            // Bun has no process.resourcesPath, so the compiled sidecar cannot find the packaged desktop scripts itself.
            // baseEnv is spread last so an override the user already set wins.
            const env = {
              ...(typeof process.resourcesPath === 'string'
                ? packagedProviderPathEnv(process.resourcesPath, process.platform)
                : {}),
              ...baseEnv
            }
            deleteEnvKeys(env, ['BUN_OPTIONS', 'BUN_BE_BUN'])
            return env
          })()
        })
      : forkProcess({
          modulePath: this.entryPath,
          args: [],
          cwd: dirname(process.execPath),
          execArgv: isBunStandaloneRuntime() ? [] : ['--max-semi-space-size=4'],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env: nodeModeEnv(baseEnv)
        })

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
    return child
  }

  private handleMessage(message: unknown): void {
    if (isComputerSidecarDiagnostic(message)) {
      logComputerDiagnostic(message.message)
      return
    }
    if (!isSidecarResponse(message)) {
      return
    }
    const pending = this.pending.get(message.id)
    if (!pending) {
      return
    }
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    if (message.ok) {
      pending.resolve(message.result)
      return
    }
    pending.reject(new RuntimeClientError(message.error.code, message.error.message))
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
    this.cleanupActiveChildListeners()
    // Restart on the next request after an active transport failure.
    this.failActiveChild(child, new RuntimeClientError('accessibility_error', error.message))
  }

  private failActiveChild(child: ChildProcess, error: RuntimeClientError): void {
    this.cleanupActiveChildListeners()
    this.child = null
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

function isSidecarResponse(message: unknown): message is ComputerSidecarResponse {
  if (!message || typeof message !== 'object') {
    return false
  }
  const record = message as Record<string, unknown>
  return typeof record.id === 'number' && typeof record.ok === 'boolean'
}
