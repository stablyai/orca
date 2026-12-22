import type { ChildProcess } from 'node:child_process'
import type { AiVaultSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-types'
import {
  clearBunAotStartupChild,
  recordBunAotChildPreReadyFault
} from '../../runtime/bun-aot-runtime-health'
import {
  AI_VAULT_SERVICE_READY_TIMEOUT_MS,
  attachAiVaultServiceChild,
  createAiVaultServicePendingCall,
  createAiVaultServiceReadyWaiter,
  requeueOrRejectAiVaultServiceStart,
  stopAiVaultServiceChild,
  WINDOWS_AI_VAULT_SERVICE_READY_TIMEOUT_MS,
  type AiVaultServiceClientOptions,
  type AiVaultServiceInvalidations,
  type AiVaultServicePendingCall,
  type AiVaultServiceReadyWaiter
} from './session-scanner-service-client-state'
import type { AiVaultServiceOutOfMemoryRecovery } from './session-scanner-service-oom-recovery'
import type { AiVaultServiceRestartPolicy } from './session-scanner-service-restart-policy'
import type {
  AiVaultServiceDeferredInvalidations,
  AiVaultServiceSessionSearchHold
} from './session-scanner-service-idle-policy'
import {
  isAiVaultServiceChildMessage,
  type AiVaultServiceRequest,
  type AiVaultServiceRequestBody
} from './session-scanner-service-protocol'
import {
  answerAiVaultServiceCall,
  sendAiVaultServiceCall,
  type AiVaultServiceScanListener
} from './session-scanner-service-request-deadline'
import { answerAiVaultServiceSessionSearchRoots } from './session-scanner-service-root-answer'

export function settleAiVaultServiceReadyWaiter(
  waiter: AiVaultServiceReadyWaiter | null,
  outcome: { ok: true; child: ChildProcess } | { ok: false; error: Error }
): boolean {
  if (!waiter) {
    return false
  }
  clearTimeout(waiter.timer)
  if (outcome.ok) {
    waiter.resolve(outcome.child)
  } else {
    waiter.reject(outcome.error)
  }
  return true
}

export function disposeAiVaultServiceState(args: {
  active: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>
  queue: AiVaultServicePendingCall[]
  readyWaiter: AiVaultServiceReadyWaiter | null
  error: Error
  rejectCall: (call: AiVaultServicePendingCall, error: Error) => void
}): void {
  settleAiVaultServiceReadyWaiter(args.readyWaiter, { ok: false, error: args.error })
  for (const call of [...args.active.values(), ...args.queue]) {
    args.rejectCall(call, args.error)
  }
  args.active.clear()
  args.queue.length = 0
}

export function buildAiVaultServicePendingRequest(args: {
  id: number
  body: AiVaultServiceRequestBody
  signal?: AbortSignal
  scanListener?: AiVaultServiceScanListener
  queue: AiVaultServicePendingCall[]
  onCancel: (call: AiVaultServicePendingCall) => void
  onEnqueued: () => void
}): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spreading a discriminated union with its required `id` satisfies AiVaultServiceRequest.
  const request = { ...args.body, id: args.id } as AiVaultServiceRequest
  return new Promise((resolve, reject) => {
    args.queue.push(
      createAiVaultServicePendingCall(
        request,
        args.signal,
        resolve,
        reject,
        args.onCancel,
        args.scanListener
      )
    )
    args.onEnqueued()
  })
}

export function settleAiVaultServiceReady(args: {
  child: ChildProcess | null
  waiter: AiVaultServiceReadyWaiter | null
  clearWaiter: () => void
  deferredInvalidations: AiVaultServiceDeferredInvalidations
  send: (child: ChildProcess, paths: string[]) => Promise<void>
  isDisposed: () => boolean
}): void {
  const { child, waiter } = args
  if (!child || !waiter) {
    return
  }
  args.deferredInvalidations.confirmReady()
  // Flush paths queued while the child was booting before releasing pending scans.
  const late = args.deferredInvalidations.takeForInit()
  if (late) {
    args.deferredInvalidations.confirmReady()
    void args.send(child, late).catch(() => {
      if (!args.isDisposed()) {
        args.deferredInvalidations.enqueue(late)
      }
    })
  }
  args.clearWaiter()
  settleAiVaultServiceReadyWaiter(waiter, { ok: true, child })
}

export function launchAiVaultServiceChild(args: {
  options: AiVaultServiceClientOptions
  afterOutOfMemory: boolean
  deferredInvalidations: AiVaultServiceDeferredInvalidations
  sessionSearch: AiVaultServiceSessionSearchHold
  onCreated: (child: ChildProcess, waiter: AiVaultServiceReadyWaiter) => void
  onMessage: (message: unknown) => void
  onFault: (error: Error) => void
}): Promise<ChildProcess> {
  const child = args.options.processFactory({ afterOutOfMemory: args.afterOutOfMemory })
  const readyTimeoutMs =
    process.platform === 'win32'
      ? WINDOWS_AI_VAULT_SERVICE_READY_TIMEOUT_MS
      : AI_VAULT_SERVICE_READY_TIMEOUT_MS
  const waiter = createAiVaultServiceReadyWaiter(readyTimeoutMs, () =>
    args.onFault(new Error('AI Vault service did not become ready.'))
  )
  args.onCreated(child, waiter)
  const pendingInvalidations = args.deferredInvalidations.takeForInit()
  try {
    const rawInit = args.options.init()
    const init = {
      ...rawInit,
      sessionSearch: args.sessionSearch.prepareInit(rawInit.sessionSearch)
    }
    attachAiVaultServiceChild(
      child,
      pendingInvalidations ? { ...init, pendingInvalidations } : init,
      {
        onMessage: args.onMessage,
        onFault: args.onFault,
        onStderr: args.options.onStderr
      }
    )
  } catch (error) {
    args.onFault(error instanceof Error ? error : new Error(String(error)))
  }
  return waiter.promise
}

export function routeAiVaultServiceChildMessage(
  message: unknown,
  state: {
    getChild: () => ChildProcess | null
    options: AiVaultServiceClientOptions
    active: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>
    onReady: () => void
    onSearchState: (idle: boolean, status: AiVaultSearchStatus, epoch: number) => void
    onInvalidated: (generation: number) => void
    onCallSettled: (lane: AiVaultServicePendingCall['lane']) => void
    onFault: (error: Error) => void
  }
): void {
  if (!isAiVaultServiceChildMessage(message) || message.type === 'trace') {
    state.onFault(new Error('AI Vault service sent a malformed message.'))
    return
  }
  if (message.type === 'sessionSearchRoots') {
    answerAiVaultServiceSessionSearchRoots(
      state.getChild(),
      message.id,
      state.options,
      state.getChild
    )
    return
  }
  if (message.type === 'ready') {
    const child = state.getChild()
    if (child) {
      clearBunAotStartupChild(child)
    }
    state.onReady()
    return
  }
  if (message.type === 'searchState') {
    state.onSearchState(message.idle, message.status, message.epoch)
    return
  }
  if (message.type === 'invalidated') {
    state.onInvalidated(message.generation)
    return
  }
  const call = [...state.active.values()].find((entry) => entry.request.id === message.id)
  if (call && answerAiVaultServiceCall(call, message)) {
    state.onCallSettled(call.lane)
  }
}

function classifyAiVaultPreReadyFault(error: Error): { reason: string; exitCode?: number } {
  const msg = error.message
  if (msg.includes('did not become ready')) {
    return { reason: 'ready_timeout' }
  }
  if (msg.includes('disconnected')) {
    return { reason: 'disconnect_before_ready' }
  }
  if (msg.includes('malformed message')) {
    return { reason: 'malformed_message' }
  }
  const exitMatch = /exited \((-?\d+)\)/.exec(msg)
  if (exitMatch) {
    return { reason: 'exit_before_ready', exitCode: Number.parseInt(exitMatch[1], 10) }
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null
  return { reason: code ? `error_${code}` : 'startup_failed' }
}

export function faultAiVaultServiceChild(args: {
  child: ChildProcess
  error: Error
  retire: boolean
  readyWaiter: AiVaultServiceReadyWaiter | null
  clearReadyWaiter: () => void
  deferredInvalidations: AiVaultServiceDeferredInvalidations
  restartPolicy: AiVaultServiceRestartPolicy
  outOfMemory: AiVaultServiceOutOfMemoryRecovery
  invalidations: AiVaultServiceInvalidations
  active: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>
  queue: AiVaultServicePendingCall[]
  isDisposed: () => boolean
  pump: () => void
}): void {
  stopAiVaultServiceChild(args.child, args.retire)
  if (settleAiVaultServiceReadyWaiter(args.readyWaiter, { ok: false, error: args.error })) {
    const fault = classifyAiVaultPreReadyFault(args.error)
    recordBunAotChildPreReadyFault(args.child, fault.reason, { exitCode: fault.exitCode })
    args.clearReadyWaiter()
    args.deferredInvalidations.restoreOnFault()
  }
  // Record the respawn decision before settling calls that may retry.
  args.restartPolicy.recordFault(args.pump)
  const active = [...args.active.values()]
  args.active.clear()
  for (const call of args.outOfMemory.onFault(
    args.child,
    args.error,
    active,
    args.retire,
    args.queue,
    args.pump
  )) {
    requeueOrRejectAiVaultServiceStart(
      call,
      args.queue,
      args.error,
      !args.isDisposed() && args.restartPolicy.restartScheduled
    )
  }
  args.invalidations.rejectAll(args.error)
}

export function pumpAiVaultServiceLanes(state: {
  active: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>
  queue: AiVaultServicePendingCall[]
  ensureChild: () => Promise<ChildProcess>
  onDeadline: (error: Error) => void
  onStartFailure: (call: AiVaultServicePendingCall, error: Error) => void
}): void {
  for (const lane of ['cache', 'interactive'] as const) {
    if (state.active.has(lane)) {
      continue
    }
    const index = state.queue.findIndex((call) => call.lane === lane)
    if (index === -1) {
      continue
    }
    const call = state.queue.splice(index, 1)[0]!
    state.active.set(lane, call)
    void state.ensureChild().then(
      (child) =>
        sendAiVaultServiceCall(
          child,
          call,
          () => state.active.get(call.lane) === call,
          state.onDeadline
        ),
      (error: Error) => {
        if (state.active.get(lane) !== call) {
          return
        }
        state.active.delete(lane)
        state.onStartFailure(call, error)
      }
    )
  }
}
