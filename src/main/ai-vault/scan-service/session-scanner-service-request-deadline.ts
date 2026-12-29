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
  if (call.cancelled || !call.sent) {
    return
  }
  if (call.request.operation === 'titles' && work.contentBytesRead > 0) {
    // A large transcript may take several deadlines to parse. Only time out a stalled read.
    call.timer?.refresh()
  } else if (call.request.operation === 'scan') {
    call.scanListener?.work(work)
  }
}

/** Returns whether the child's answer finished the call. */
export function answerAiVaultServiceCall(
  call: AiVaultServicePendingCall,
  message: Extract<
    AiVaultServiceChildMessage,
    { type: 'result' | 'error' | 'progress' | 'partialSessions' | 'sessions' }
  >
): boolean {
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
