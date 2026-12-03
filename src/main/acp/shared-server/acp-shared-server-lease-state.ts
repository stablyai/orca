// Per-lease pending call cancellation, exit notification, per-lease read pause, event dispatch, and sessionId binding.
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import {
  dispatchAcpSessionNotification,
  handleAcpSessionRequest
} from '../protocol/acp-session-call'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import type { AcpSharedServerHost } from './acp-shared-server-types'

export function diagnoseLease(
  onDiagnostic: AcpAgentConnectionOptions['onDiagnostic'],
  message: string
): void {
  try {
    onDiagnostic?.(message)
  } catch {
    /* Diagnostics cannot break delivery. */
  }
}

export type LeaseExitListener = (
  exit: ProviderProcessExit,
  requested?: boolean,
  lost?: Error
) => void

export class AcpLeasePendingCalls {
  private readonly rejectors = new Set<(error: Error) => void>()
  private readonly requestIds = new Set<number>()

  trackId(id: number): () => void {
    this.requestIds.add(id)
    return () => {
      this.requestIds.delete(id)
    }
  }

  track<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const abort = (error: Error): void => {
        this.rejectors.delete(abort)
        reject(error)
      }
      this.rejectors.add(abort)
      promise.then(
        (value) => {
          if (this.rejectors.delete(abort)) {
            resolve(value)
          }
        },
        (error: unknown) => {
          if (this.rejectors.delete(abort)) {
            reject(error)
          }
        }
      )
    })
  }

  takeRequestIds(): number[] {
    const ids = Array.from(this.requestIds)
    this.requestIds.clear()
    return ids
  }

  rejectAll(error: Error): void {
    const list = Array.from(this.rejectors)
    this.rejectors.clear()
    for (const reject of list) {
      reject(error)
    }
  }
}

export class AcpLeaseExitState {
  exited = false
  status: ProviderProcessExit | null = null
  private readonly listeners = new Set<LeaseExitListener>()

  onExit(listener: LeaseExitListener, requested: boolean, lost: Error | undefined): void {
    if (this.exited && this.status) {
      listener(this.status, requested, lost)
      return
    }
    this.listeners.add(listener)
  }

  finish(
    error: Error,
    expected: boolean,
    exit: ProviderProcessExit,
    requested: boolean,
    lost: Error | undefined,
    onExitOption: AcpAgentConnectionOptions['onExit'],
    diagnose: (message: string) => void
  ): void {
    if (this.exited) {
      return
    }
    this.exited = true
    this.status = exit
    const listeners = Array.from(this.listeners)
    this.listeners.clear()
    try {
      onExitOption?.(error, { expected, exit })
    } catch (failure) {
      diagnose(String(failure))
    }
    for (const listener of listeners) {
      try {
        listener(exit, requested, lost)
      } catch (failure) {
        diagnose(String(failure))
      }
    }
  }
}

export class AcpLeaseEventDispatcher {
  private readonly listeners = new Set<(event: AcpSessionEvent) => void>()
  private readonly pausedQueue: { method: string; params: unknown }[] = []
  private paused = false
  private reportedUpdateAnomaly = false
  registeredSessionId: string | null = null

  subscribe(listener: (event: AcpSessionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  clear(): void {
    this.paused = false
    this.pausedQueue.length = 0
    this.listeners.clear()
  }

  pause(): void {
    this.paused = true
  }

  resume(
    isClosed: () => boolean,
    options: AcpAgentConnectionOptions,
    diagnose: (message: string) => void
  ): void {
    this.paused = false
    while (!this.paused && !isClosed() && this.pausedQueue.length > 0) {
      const next = this.pausedQueue.shift()!
      this.dispatch(next.method, next.params, options, diagnose)
    }
  }

  bind(host: AcpSharedServerHost, lease: AcpSharedServerLease, sessionId: string): void {
    if (this.registeredSessionId && this.registeredSessionId !== sessionId) {
      host.unregisterSession(this.registeredSessionId, lease)
    }
    this.registeredSessionId = sessionId
    host.registerSession(sessionId, lease)
  }

  unbind(host: AcpSharedServerHost, lease: AcpSharedServerLease): void {
    if (this.registeredSessionId) {
      host.unregisterSession(this.registeredSessionId, lease)
      this.registeredSessionId = null
    }
  }

  deliverNotification(
    closed: boolean,
    method: string,
    params: unknown,
    options: AcpAgentConnectionOptions,
    diagnose: (message: string) => void
  ): void {
    if (closed) {
      return
    }
    if (this.paused) {
      this.pausedQueue.push({ method, params })
      return
    }
    this.dispatch(method, params, options, diagnose)
  }

  private dispatch(
    method: string,
    params: unknown,
    options: AcpAgentConnectionOptions,
    diagnose: (message: string) => void
  ): void {
    dispatchAcpSessionNotification(
      method,
      params,
      this.listeners,
      options.onExtensionNotification,
      diagnose,
      () => !this.reportedUpdateAnomaly && ((this.reportedUpdateAnomaly = true), true)
    )
  }

  handleRequest(
    closed: boolean,
    startedSessionId: string | undefined,
    method: string,
    params: unknown,
    context: AcpRequestContext,
    options: AcpAgentConnectionOptions,
    diagnose: (message: string) => void
  ): unknown {
    if (closed) {
      if (method === 'session/request_permission') {
        return { outcome: { outcome: 'cancelled' } }
      }
      throw new AcpConnectionClosedError()
    }
    return handleAcpSessionRequest(method, params, context, startedSessionId, options, diagnose)
  }
}
