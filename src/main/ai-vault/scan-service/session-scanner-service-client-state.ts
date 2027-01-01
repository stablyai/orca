import { unwatchBunAotHelperMemory } from '../../bun-runtime/bun-aot-helper-session-health'
import { recordRelayedSpan } from '../../observability/tracer'
import type { SessionSearchScanRoots } from '../../ai-vault-search/discovery/session-search-scan-roots'
import type { ChildProcess } from 'node:child_process'
import { createAiVaultScanCancelledError } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { WSL_CHANNEL_CLOSE_GRACE_MS } from '../../wsl/execution/wsl-command-channel'
import type { AiVaultServiceScanListener } from './session-scanner-service-request-deadline'
import { trackAiVaultServiceStderr } from './session-scanner-service-exit'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  isAiVaultServiceChildMessage,
  aiVaultServiceLane,
  type AiVaultServiceInit,
  type AiVaultServiceLane,
  type AiVaultServiceRequest
} from './session-scanner-service-protocol'

export const AI_VAULT_SERVICE_READY_TIMEOUT_MS = 5_000
export const AI_VAULT_SERVICE_MAX_CALLS = 16
export const AI_VAULT_SERVICE_IDLE_TIMEOUT_MS = 5 * 60_000
export const AI_VAULT_SERVICE_BACKGROUND_RECONCILE_IDLE_TIMEOUT_MS = 15_000
export const AI_VAULT_SERVICE_REPLACE_IDLE_TIMEOUT_MS = 1_000
export const AI_VAULT_SERVICE_BACKGROUND_RECONCILE_MS = 10 * 60_000
export const AI_VAULT_SERVICE_SHUTDOWN_TIMEOUT_MS = 2_000
/** A retiring service drains its lanes, then gives each WSL reader its EOF grace before exiting. */
export const AI_VAULT_SERVICE_RETIRE_TIMEOUT_MS =
  AI_VAULT_SERVICE_SHUTDOWN_TIMEOUT_MS + WSL_CHANNEL_CLOSE_GRACE_MS

/** `afterOutOfMemory`: an earlier child exhausted its heap, so this one needs more room. */
export type AiVaultServiceProcessFactory = (options: { afterOutOfMemory: boolean }) => ChildProcess
export type AiVaultServiceClientOptions = {
  processFactory: AiVaultServiceProcessFactory
  /** Resolve current consent on every spawn. */
  init: () => Omit<AiVaultServiceInit, 'type' | 'protocol'>
  resolveSessionSearchRoots?: () => Promise<SessionSearchScanRoots>
  idleTimeoutMs?: number
  backgroundReconcileMs?: number
  /** Asked at each background wake; false leaves the scanner retired until a request needs it. */
  canWakeInBackground?: () => boolean
  /** True once a new child would get a better runtime, so this one stops at the first quiet moment. */
  shouldReplaceChild?: () => boolean
  onStderr?: (text: string) => void
}

export type AiVaultServiceInvalidation = {
  resolve: () => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class AiVaultServiceInvalidations {
  private readonly pending = new Map<number, AiVaultServiceInvalidation>()
  private generation = 0

  get size(): number {
    return this.pending.size
  }

  open(
    timeoutMs: number,
    onTimeout: (generation: number) => void,
    send: (generation: number) => void
  ): Promise<void> {
    const generation = ++this.generation
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => onTimeout(generation), timeoutMs)
      timer.unref?.()
      this.pending.set(generation, { resolve, reject, timer })
      send(generation)
    })
  }

  /** IPC ordering protects later requests; only idle children fault on missing acknowledgement. */
  send(
    child: ChildProcess,
    paths: string[],
    lanes: { busy: () => boolean; onFault: (error: Error) => void }
  ): Promise<void> {
    return this.open(
      AI_VAULT_SERVICE_READY_TIMEOUT_MS,
      (generation) =>
        lanes.busy()
          ? void this.settle(generation)
          : lanes.onFault(new Error('AI Vault service cache invalidation timed out.')),
      (generation) => child.send({ type: 'invalidate', generation, paths })
    )
  }

  settle(generation: number): boolean {
    const entry = this.pending.get(generation)
    if (!entry) {
      return false
    }
    clearTimeout(entry.timer)
    this.pending.delete(generation)
    entry.resolve()
    return true
  }

  rejectAll(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }
}

export function retireAiVaultServiceChild(child: ChildProcess): void {
  unwatchBunAotHelperMemory(child)
  child.removeAllListeners('message')
  child.removeAllListeners('disconnect')
  child.removeAllListeners('error')
  child.removeAllListeners('exit')
  const killTimer = setTimeout(() => child.kill(), AI_VAULT_SERVICE_RETIRE_TIMEOUT_MS)
  killTimer.unref?.()
  child.once('exit', () => clearTimeout(killTimer))
  child.send({ type: 'shutdown' }, () => undefined)
  child.unref()
}

/** Retire on request deadlines to allow cache persistence; kill broken channels immediately. */
export function stopAiVaultServiceChild(child: ChildProcess, retire: boolean): void {
  if (retire) {
    retireAiVaultServiceChild(child)
    return
  }
  unwatchBunAotHelperMemory(child)
  child.removeAllListeners()
  child.kill()
}

export function createAiVaultServicePendingCall(
  request: AiVaultServiceRequest,
  signal: AbortSignal | undefined,
  resolve: (value: unknown) => void,
  reject: (error: Error) => void,
  cancel: (call: AiVaultServicePendingCall) => void,
  scanListener?: AiVaultServiceScanListener
): AiVaultServicePendingCall {
  const call: AiVaultServicePendingCall = {
    request,
    scanListener,
    lane: aiVaultServiceLane(request.operation),
    signal,
    resolve,
    reject,
    timer: null,
    onAbort: null,
    cancelled: false,
    sent: false,
    startRetried: false
  }
  if (signal) {
    call.onAbort = () => cancel(call)
    signal.addEventListener('abort', call.onAbort, { once: true })
  }
  return call
}

export function armAiVaultServiceCancellationTimeout(
  call: AiVaultServicePendingCall,
  onExpired: () => void
): void {
  if (call.timer) {
    clearTimeout(call.timer)
  }
  call.timer = setTimeout(onExpired, AI_VAULT_SERVICE_SHUTDOWN_TIMEOUT_MS)
  call.timer.unref?.()
}

export function cancelAiVaultServiceCall(
  call: AiVaultServicePendingCall,
  lanes: {
    queue: AiVaultServicePendingCall[]
    active: Map<AiVaultServiceLane, AiVaultServicePendingCall>
    child: ChildProcess | null
    pump: () => void
    onFault: (error: Error) => void
  }
): void {
  if (call.cancelled) {
    return
  }
  call.cancelled = true
  call.reject(createAiVaultScanCancelledError())
  const queuedIndex = lanes.queue.indexOf(call)
  if (queuedIndex !== -1) {
    lanes.queue.splice(queuedIndex, 1)
    clearAiVaultServiceCall(call)
    lanes.pump()
    return
  }
  if (lanes.active.get(call.lane) !== call) {
    return
  }
  // Unsent calls get no acknowledgement; waiting would stall the lane and fault a healthy child.
  if (!call.sent) {
    lanes.active.delete(call.lane)
    clearAiVaultServiceCall(call)
    lanes.pump()
    return
  }
  lanes.child?.send({ type: 'cancel', id: call.request.id })
  armAiVaultServiceCancellationTimeout(call, () =>
    lanes.onFault(new Error('AI Vault service did not cancel within 2000ms.'))
  )
}

export function attachAiVaultServiceChild(
  child: ChildProcess,
  init: ReturnType<AiVaultServiceClientOptions['init']>,
  handlers: {
    onMessage: (message: unknown) => void
    onFault: (error: Error) => void
    onStderr?: (text: string) => void
  }
): void {
  child.on('message', (message: unknown) => {
    if (isAiVaultServiceChildMessage(message) && message.type === 'trace') {
      recordRelayedSpan(message.record)
    } else {
      handlers.onMessage(message)
    }
  })
  child.on('error', handlers.onFault)
  child.on('disconnect', () => handlers.onFault(new Error('AI Vault service disconnected.')))
  child.on('exit', (code) => handlers.onFault(new Error(`AI Vault service exited (${code}).`)))
  // Decode across chunks so a multibyte character split between them survives into the exit trace.
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (text: string) => {
    trackAiVaultServiceStderr(child, text)
    handlers.onStderr?.(text)
  })
  child.send({
    type: 'init',
    protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
    ...init
  } satisfies AiVaultServiceInit)
}

/** Retry an unsent cold-start request once when a respawn is scheduled. */
export function requeueOrRejectAiVaultServiceStart(
  call: AiVaultServicePendingCall,
  queue: AiVaultServicePendingCall[],
  error: Error,
  respawning: boolean
): void {
  if (!respawning || call.sent || call.cancelled || call.startRetried) {
    rejectAiVaultServiceCall(call, error)
    return
  }
  call.startRetried = true
  queue.unshift(call)
}

export function clearAiVaultServiceCall(call: AiVaultServicePendingCall): void {
  if (call.timer) {
    clearTimeout(call.timer)
    call.timer = null
  }
  if (call.signal && call.onAbort) {
    call.signal.removeEventListener('abort', call.onAbort)
    call.onAbort = null
  }
}

export function rejectAiVaultServiceCall(call: AiVaultServicePendingCall, error: Error): void {
  clearAiVaultServiceCall(call)
  if (!call.cancelled) {
    call.reject(error)
  }
}

export type AiVaultServicePendingCall = {
  request: AiVaultServiceRequest
  lane: AiVaultServiceLane
  signal?: AbortSignal
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout | null
  onAbort: (() => void) | null
  cancelled: boolean
  sent: boolean
  startRetried: boolean
  scanListener?: AiVaultServiceScanListener
}

export class AiVaultServiceIdleRetirement {
  private timer: NodeJS.Timeout | null = null
  private idleSince: number | null = null
  private deadlineMs: number | null = null

  /** Pause the timer without resetting elapsed idle time (e.g. during a brief periodic search pass). */
  pause(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.deadlineMs = null
  }

  clear(): void {
    this.pause()
    this.idleSince = null
  }

  schedule(busy: boolean, timeoutMs: number, retire: () => void): void {
    if (busy) {
      return
    }
    const now = performance.now()
    this.idleSince ??= now
    const remainingMs = Math.max(0, timeoutMs - (now - this.idleSince))
    const nextDeadline = now + remainingMs
    if (this.timer && this.deadlineMs !== null && nextDeadline >= this.deadlineMs) {
      return
    }
    this.pause()
    this.deadlineMs = nextDeadline
    this.timer = setTimeout(() => {
      this.timer = null
      this.idleSince = null
      this.deadlineMs = null
      retire()
    }, remainingMs)
    this.timer.unref?.()
  }
}
