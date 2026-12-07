// Per-lease pending call cancellation, exit notification, FIFO paused queue with byte budget, and sessionId binding.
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
import { dropUnroutedFrame, runUnroutedRequest } from './acp-shared-server-session-router'
import type { AcpSharedServerHost } from './acp-shared-server-types'

/** Sized above LOAD_HISTORY_MAX_FRAMES (20_000) + settlements and ACP_MAX_LINE_BYTES (31 MiB) so no valid frame or history replay kills a paused lease. */
export const MAX_PAUSED_QUEUE_ENTRIES = 20_480
export const MAX_PAUSED_QUEUE_BYTES = 64 * 1024 * 1024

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

function estimatePayloadBytes(value: unknown, depth = 0): number {
  if (value instanceof Error) {
    let bytes =
      Buffer.byteLength(value.message, 'utf8') + Buffer.byteLength(value.stack ?? '', 'utf8') + 64
    if (depth < 2) {
      if ('data' in value && value.data !== undefined) {
        bytes += estimatePayloadBytes(value.data, depth + 1)
      }
      if ('issues' in value && value.issues !== undefined) {
        bytes += estimatePayloadBytes(value.issues, depth + 1)
      }
      if (value.cause !== undefined) {
        bytes += estimatePayloadBytes(value.cause, depth + 1)
      }
    }
    return bytes
  }
  try {
    const serialized = JSON.stringify(value)
    return (serialized ? Buffer.byteLength(serialized, 'utf8') : 0) + 64
  } catch {
    return 1_024
  }
}

export type LeaseExitListener = (
  exit: ProviderProcessExit,
  requested?: boolean,
  lost?: Error
) => void

export type TrackedLeaseRequest = {
  id: number
  onLateReply?: (result: unknown, hasResult: boolean) => void
}

export class AcpLeasePendingCalls {
  private readonly rejectors = new Set<(error: Error) => void>()
  private readonly requests = new Map<number, TrackedLeaseRequest>()

  trackId(id: number, onLateReply?: (result: unknown, hasResult: boolean) => void): () => void {
    this.requests.set(id, { id, ...(onLateReply ? { onLateReply } : {}) })
    return () => {
      this.requests.delete(id)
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

  takeRequests(): TrackedLeaseRequest[] {
    const entries = Array.from(this.requests.values())
    this.requests.clear()
    return entries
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

type PausedDelivery =
  | { kind: 'notification'; method: string; params: unknown; bytes: number }
  | { kind: 'settlement'; run: () => void; bytes: number; onDrop?: () => void }

export class AcpLeaseEventDispatcher {
  private readonly listeners = new Set<(event: AcpSessionEvent) => void>()
  private readonly pausedQueue: PausedDelivery[] = []
  private pausedBytes = 0
  private paused = false
  private heldForKept = false
  private reportedUpdateAnomaly = false
  registeredSessionId: string | null = null

  constructor(
    private readonly options: AcpAgentConnectionOptions,
    private readonly diagnose: (message: string) => void
  ) {}

  subscribe(listener: (event: AcpSessionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  clear(): void {
    this.paused = false
    this.heldForKept = false
    const dropped = this.pausedQueue.splice(0)
    this.pausedBytes = 0
    this.listeners.clear()
    dropped.forEach((item) => item.kind === 'settlement' && item.onDrop?.())
  }

  pause(kept = false): void {
    this[kept ? 'heldForKept' : 'paused'] = true
  }

  resume(isClosed: () => boolean, kept = false): void {
    this[kept ? 'heldForKept' : 'paused'] = false
    while (!this.paused && !this.heldForKept && !isClosed() && this.pausedQueue.length > 0) {
      const next = this.pausedQueue.shift()!
      this.pausedBytes = Math.max(0, this.pausedBytes - next.bytes)
      if (next.kind === 'notification') {
        this.dispatch(next.method, next.params)
      } else {
        next.run()
      }
    }
  }

  /** Runs a lease RPC settlement in FIFO order behind any paused notifications for this lease. */
  deliverSettlement(
    run: () => void,
    payload: unknown,
    isClosed: () => boolean,
    onOverflow: (err: Error) => void,
    onDrop?: () => void
  ): void {
    if (isClosed()) {
      onDrop?.()
      return
    }
    if (!this.paused && !this.heldForKept && this.pausedQueue.length === 0) {
      run()
      return
    }
    this.enqueue(
      { kind: 'settlement', run, bytes: estimatePayloadBytes(payload), onDrop },
      onOverflow
    )
  }

  bind(host: AcpSharedServerHost, lease: AcpSharedServerLease, sessionId: string): void {
    const previous = this.registeredSessionId
    // Register before unbinding any previous id so a conflict leaves existing routes intact.
    const buffered = host.registerSession(sessionId, lease)
    if (previous && previous !== sessionId) {
      host.unregisterSession(previous, lease)
    }
    this.registeredSessionId = sessionId
    // Kept state updates (mode, config, commands) land ahead of buffered unrouted frames.
    const updates = lease.kept?.takeKeptUpdates(sessionId)
    updates?.forEach((u) => !lease.closed && this.dispatch(u.method, u.params))
    for (const frame of buffered) {
      if (lease.closed) {
        dropUnroutedFrame(frame)
      } else if (frame.kind === 'notification') {
        lease.deliverNotification(frame.method, frame.params)
      } else {
        this.deliverSettlement(
          frame.kind === 'request' ? () => runUnroutedRequest(lease, frame) : frame.run,
          frame.kind === 'request' ? frame.params : undefined,
          () => lease.closed,
          lease.handleServerLost,
          () => dropUnroutedFrame(frame)
        )
      }
    }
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
    onOverflow: (err: Error) => void
  ): void {
    if (closed) {
      return
    }
    if (this.paused || this.heldForKept || this.pausedQueue.length > 0) {
      this.enqueue(
        { kind: 'notification', method, params, bytes: estimatePayloadBytes(params) },
        onOverflow
      )
      return
    }
    this.dispatch(method, params)
  }

  private enqueue(item: PausedDelivery, onOverflow: (err: Error) => void): void {
    if (
      this.pausedQueue.length >= MAX_PAUSED_QUEUE_ENTRIES ||
      this.pausedBytes + item.bytes > MAX_PAUSED_QUEUE_BYTES
    ) {
      if (item.kind === 'settlement') {
        item.onDrop?.()
      }
      onOverflow(new Error('ACP shared-server lease paused notification buffer exceeded'))
      return
    }
    this.pausedQueue.push(item)
    this.pausedBytes += item.bytes
  }

  private dispatch(method: string, params: unknown): void {
    dispatchAcpSessionNotification(
      method,
      params,
      this.listeners,
      this.options.onExtensionNotification,
      this.diagnose,
      () => !this.reportedUpdateAnomaly && ((this.reportedUpdateAnomaly = true), true)
    )
  }

  handleRequest(
    closed: boolean,
    startedSessionId: string | undefined,
    method: string,
    params: unknown,
    context: AcpRequestContext
  ): unknown {
    if (closed) {
      if (method === 'session/request_permission') {
        return { outcome: { outcome: 'cancelled' } }
      }
      throw new AcpConnectionClosedError()
    }
    return handleAcpSessionRequest(
      method,
      params,
      context,
      startedSessionId,
      this.options,
      this.diagnose
    )
  }
}
