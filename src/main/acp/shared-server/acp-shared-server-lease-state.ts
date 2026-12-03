// Per-lease pending call cancellation, exit notification, event dispatch, and sessionId binding.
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

export type LeaseExitListener = (
  exit: ProviderProcessExit,
  requested?: boolean,
  lost?: Error
) => void

export class AcpLeasePendingCalls {
  private readonly rejectors = new Set<(error: Error) => void>()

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
  private reportedUpdateAnomaly = false
  registeredSessionId: string | null = null

  subscribe(listener: (event: AcpSessionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  clear(): void {
    this.listeners.clear()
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
