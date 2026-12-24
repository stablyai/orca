import { startSpan } from '../../observability/tracer'
import {
  armAiVaultServiceCancellationTimeout,
  clearAiVaultServiceCall,
  rejectAiVaultServiceCall,
  type AiVaultServicePendingCall
} from './session-scanner-service-client-state'
import type {
  AiVaultServiceChildMessage,
  AiVaultServiceOperation,
  AiVaultServiceParentMessage
} from './session-scanner-service-protocol'
import type { AiVaultScanWork } from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'

export const AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS = 15_000

// The pages of each scan answer in flight; a retried send starts over.
const scanSessionPages = new WeakMap<AiVaultServicePendingCall, AiVaultSession[]>()

export type AiVaultServiceScanListener = {
  work: (work: AiVaultScanWork) => void
  partialSessions?: (sessions: AiVaultSession[]) => void
}

type AiVaultServiceChannel = { send(message: AiVaultServiceParentMessage): unknown }

// The child's readers for these never see its abort signal, so waiting for a cancel acknowledgement
// would only hold the lane longer before the same retirement.
const OPERATIONS_IGNORING_CANCEL: ReadonlySet<AiVaultServiceOperation> = new Set([
  'subagents',
  'firstPrompt'
])

/**
 * An overdue request fails alone: a respawned child starts with cold caches and would time out the
 * same way. The child is retired only when it does not acknowledge the cancel in time, or at once
 * when the operation cannot be cancelled.
 */
function armAiVaultServiceRequestDeadline(
  call: AiVaultServicePendingCall,
  child: AiVaultServiceChannel,
  onUnresponsive: (error: Error) => void
): void {
  // Large scans run until completion, cancellation, or child exit; history size must not time them out.
  if (call.request.operation === 'scan') {
    return
  }
  const timeoutMs = AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS
  if (call.timer) {
    clearTimeout(call.timer)
  }
  call.timer = setTimeout(() => {
    // Remote clients humanize this text, so a new wording would reach older ones as "stopped unexpectedly".
    const error = new Error(`AI Vault service timed out after ${timeoutMs}ms.`)
    startSpan('aiVault.service.requestTimeout', {
      attributes: { operation: call.request.operation }
    }).fail(error)
    if (OPERATIONS_IGNORING_CANCEL.has(call.request.operation)) {
      onUnresponsive(error)
      return
    }
    rejectAiVaultServiceCall(call, error)
    // Same contract as a caller's abort: the lane stays held until the child acknowledges.
    call.cancelled = true
    child.send({ type: 'cancel', id: call.request.id })
    armAiVaultServiceCancellationTimeout(call, () => onUnresponsive(error))
  }, timeoutMs)
  call.timer.unref?.()
}

// Once History uses the shared slot, its next request must wait for the admitted sidebar scan.
const reserved = new WeakSet<AiVaultServicePendingCall>()
type ActiveCalls = ReadonlyMap<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>

export function scanTurn(history?: ActiveCalls, sidebar?: AiVaultServicePendingCall[]) {
  const front = sidebar?.find((call) => call.lane === 'cache')
  const sidebarFirst = !!front && reserved.has(front)
  return (local: () => void, peer?: () => void, transient = false): void => {
    const [first, second] = sidebarFirst === transient ? [local, peer] : [peer, local]
    first?.()
    second?.()
    if (history?.get('cache')?.request.operation === 'scan') {
      const waiting = sidebar?.find((call) => call.request.operation === 'scan')
      if (waiting) {
        reserved.add(waiting)
      }
    }
  }
}

// A History request can arrive after a transient scan has taken the slot. Interrupt only
// that attempt: the sidebar caller keeps its queue admission, promise and abort listener.
const yielded = new WeakSet<AiVaultServicePendingCall>()
const interrupted = new WeakMap<AiVaultServicePendingCall, () => void>()

export function yieldSidebarScan(
  active: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>,
  queue: AiVaultServicePendingCall[],
  child: AiVaultServiceChannel | null,
  nextId: () => number,
  onUnresponsive: (error: Error) => void
): void {
  const call = active.get('cache')
  if (
    !call ||
    call.request.operation !== 'scan' ||
    call.cancelled ||
    yielded.has(call) ||
    reserved.has(call)
  ) {
    return
  }
  // A cancelled History request may withdraw before the sidebar acknowledges its interruption.
  yielded.add(call)
  if (!call.sent) {
    active.delete('cache')
    queue.unshift(call)
    return
  }
  interrupted.set(call, () => {
    call.sent = false
    call.request = { ...call.request, id: nextId() }
    queue.unshift(call)
  })
  armAiVaultServiceCancellationTimeout(call, () =>
    onUnresponsive(new Error('AI Vault service did not cancel within 2000ms.'))
  )
  child?.send({ type: 'cancel', id: call.request.id })
}

// An ack and the exit of a preempted worker both end the old attempt. Its timer
// must never retire a replacement worker. Keep the caller's own abort listener.
export function resumeInterruptedScan(call: AiVaultServicePendingCall): boolean {
  const resume = interrupted.get(call)
  if (!resume || call.cancelled) {
    return false
  }
  if (call.timer) {
    clearTimeout(call.timer)
    call.timer = null
  }
  interrupted.delete(call)
  scanSessionPages.delete(call)
  resume()
  return true
}

/** Startup time does not count toward request deadlines. */
export function sendAiVaultServiceCall(
  child: AiVaultServiceChannel,
  call: AiVaultServicePendingCall,
  isActive: () => boolean,
  onUnresponsive: (error: Error) => void
): void {
  if (call.cancelled || !isActive()) {
    return
  }
  armAiVaultServiceRequestDeadline(call, child, onUnresponsive)
  scanSessionPages.delete(call)
  call.sent = true
  child.send(call.request)
}

export function noteAiVaultServiceScanProgress(
  call: AiVaultServicePendingCall,
  work: AiVaultScanWork
): void {
  if (call.cancelled || !call.sent || call.request.operation !== 'scan') {
    return
  }
  call.scanListener?.work(work)
}

/** Returns whether the child's answer finished the call. */
export function answerAiVaultServiceCall(
  call: AiVaultServicePendingCall,
  message: Extract<
    AiVaultServiceChildMessage,
    { type: 'result' | 'error' | 'progress' | 'partialSessions' | 'sessions' }
  >
): boolean {
  if (interrupted.has(call) && !call.cancelled) {
    return (message.type === 'result' || message.type === 'error') && resumeInterruptedScan(call)
  }
  if (message.type === 'progress') {
    noteAiVaultServiceScanProgress(call, message.work)
    return false
  }
  if (message.type === 'partialSessions') {
    if (!call.cancelled && call.sent && call.request.operation === 'scan') {
      call.scanListener?.partialSessions?.(message.sessions)
    }
    return false
  }
  if (message.type === 'sessions') {
    if (!call.cancelled && call.sent) {
      const sessions = scanSessionPages.get(call) ?? []
      scanSessionPages.set(call, sessions)
      for (const session of message.sessions) {
        sessions.push(session)
      }
    }
    return false
  }
  clearAiVaultServiceCall(call)
  const scanSessions = scanSessionPages.get(call) ?? []
  scanSessionPages.delete(call)
  if (!call.cancelled) {
    if (message.type === 'error') {
      call.reject(new Error(message.message))
    } else if (message.operation === 'scan') {
      call.resolve({
        ...message.value,
        result: { ...message.value.result, sessions: scanSessions }
      })
    } else {
      call.resolve(message.value)
    }
  }
  return true
}
