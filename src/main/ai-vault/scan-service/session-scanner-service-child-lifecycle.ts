import type { ChildProcess } from 'node:child_process'
import type { AiVaultSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-types'
import { recordScannerBunAotPreReadyFault } from '../../runtime/bun-aot-circuit-breaker'
import { clearBunAotStartupChild } from '../../runtime/bun-aot-runtime-health'
import {
  AI_VAULT_SERVICE_READY_TIMEOUT_MS,
  AI_VAULT_SERVICE_MAX_CALLS,
  attachAiVaultServiceChild,
  cancelAiVaultServiceCall,
  createAiVaultServicePendingCall,
  requeueOrRejectAiVaultServiceStart,
  stopAiVaultServiceChild,
  type AiVaultServiceClientOptions,
  type AiVaultServiceIdleRetirement,
  type AiVaultServiceInvalidations,
  type AiVaultServicePendingCall
} from './session-scanner-service-client-state'
import {
  createAiVaultServiceReadyWaiter,
  settleAiVaultServiceReadyWaiter,
  WINDOWS_AI_VAULT_SERVICE_READY_TIMEOUT_MS,
  type AiVaultServiceReadyWaiter
} from './session-scanner-service-ready-waiter'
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

// Reserve room for History. The sidebar needs one scan and one replacement
// while its previous child acknowledges cancellation.
const SIDEBAR_PENDING_LIMIT = 2

export function buildAiVaultServicePendingRequest(args: {
  id: number
  body: AiVaultServiceRequestBody
  signal?: AbortSignal
  scanListener?: AiVaultServiceScanListener
  queue: AiVaultServicePendingCall[]
  active: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>
  child: () => ChildProcess | null
  pendingOwn: number
  pendingPeer: number
  transient?: boolean
  pump: () => void
  onFault: (error: Error) => void
  sessionSearch: AiVaultServiceSessionSearchHold
  idleRetirement: AiVaultServiceIdleRetirement
}): Promise<unknown> {
  if (
    args.pendingOwn + args.pendingPeer >= AI_VAULT_SERVICE_MAX_CALLS ||
    (args.transient && args.pendingOwn >= SIDEBAR_PENDING_LIMIT)
  ) {
    return Promise.reject(new Error('AI Vault service queue is full.'))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spreading a discriminated union with its required `id` satisfies AiVaultServiceRequest.
  const request = { ...args.body, id: args.id } as AiVaultServiceRequest
  return new Promise((resolve, reject) => {
    args.queue.push(
      createAiVaultServicePendingCall(
        request,
        args.signal,
        resolve,
        reject,
        (call) =>
          cancelAiVaultServiceCall(call, {
            queue: args.queue,
            active: args.active,
            child: args.child(),
            pump: args.pump,
            onFault: args.onFault
          }),
        args.scanListener
      )
    )
    args.sessionSearch.noteInteractiveActivity()
    args.idleRetirement.clear()
    args.pump()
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
    recordScannerBunAotPreReadyFault(args.child, args.error)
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
  scanDraining: boolean
  peerActive?: Map<AiVaultServicePendingCall['lane'], AiVaultServicePendingCall>
  interruptPeer?: () => void
  retryStart: () => boolean
  pump: () => void
}): void {
  for (const lane of ['cache', 'interactive'] as const) {
    if (state.active.has(lane)) {
      continue
    }
    const index = state.queue.findIndex((call) => call.lane === lane)
    if (index === -1) {
      continue
    }
    if (state.queue[index]?.request.operation === 'scan') {
      if (state.scanDraining) {
        continue
      }
      state.interruptPeer?.()
      if (state.peerActive?.get('cache')?.request.operation === 'scan') {
        continue
      }
    }
    const call = state.queue.splice(index, 1)[0]!
    state.active.set(lane, call)
    void state.ensureChild().then(
      (child) =>
        sendAiVaultServiceCall(
          child,
          call,
          () => !call.sent && state.active.get(call.lane) === call,
          state.onDeadline
        ),
      (error: Error) => {
        if (state.active.get(lane) !== call) {
          return
        }
        state.active.delete(lane)
        requeueOrRejectAiVaultServiceStart(call, state.queue, error, state.retryStart())
        state.pump()
      }
    )
  }
}
