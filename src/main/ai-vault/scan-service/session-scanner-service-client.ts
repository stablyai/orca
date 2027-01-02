import type { ChildProcess } from 'node:child_process'
import { createAiVaultScanCancelledError } from '../scan-lifecycle/ai-vault-scan-cancellation'
import * as state from './session-scanner-service-client-state'
import type { AiVaultServiceScanListener } from './session-scanner-service-request-deadline'
import type { AiVaultServiceReadyWaiter } from './session-scanner-service-ready-waiter'
import { AiVaultServiceRestartPolicy } from './session-scanner-service-restart-policy'
import type {
  AiVaultSessionSearchInit,
  AiVaultServiceRequestBody
} from './session-scanner-service-protocol'
import { forwardWslDistroNotesToChild } from './session-scanner-service-wsl-notes'
import { AiVaultServiceOutOfMemoryRecovery } from './session-scanner-service-oom-recovery'
import {
  AiVaultServiceDeferredInvalidations,
  AiVaultServiceSessionSearchHold
} from './session-scanner-service-idle-policy'
import * as lifecycle from './session-scanner-service-child-lifecycle'
import { errorMessage } from '#shared/errors/error-message'

export class AiVaultScannerServiceClient {
  private child: ChildProcess | null = null
  private readyWaiter: AiVaultServiceReadyWaiter | null = null
  private readonly active = new Map<
    state.AiVaultServicePendingCall['lane'],
    state.AiVaultServicePendingCall
  >()
  private readonly queue: state.AiVaultServicePendingCall[] = []
  private readonly invalidations = new state.AiVaultServiceInvalidations()
  private readonly deferredInvalidations = new AiVaultServiceDeferredInvalidations()
  private nextId = 1
  private readonly idleRetirement = new state.AiVaultServiceIdleRetirement()
  private readonly restartPolicy = new AiVaultServiceRestartPolicy()
  private readonly sessionSearch = new AiVaultServiceSessionSearchHold()
  private disposed = false
  private readonly outOfMemory = new AiVaultServiceOutOfMemoryRecovery()

  private readonly stopForwardingWslNotes = forwardWslDistroNotesToChild(() => this.child)

  constructor(private readonly options: state.AiVaultServiceClientOptions) {}

  request<T>(
    body: AiVaultServiceRequestBody,
    signal?: AbortSignal,
    scanListener?: AiVaultServiceScanListener
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('AI Vault service client was disposed.'))
    }
    if (signal?.aborted) {
      return Promise.reject(createAiVaultScanCancelledError())
    }
    const cached =
      body.operation === 'searchStatus' && !this.child && !this.readyWaiter
        ? this.sessionSearch.cachedStatusForColdInit(() => this.options.init().sessionSearch)
        : null
    if (cached) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers of searchStatus expect AiVaultSearchStatus.
      return Promise.resolve(cached as T)
    }
    if (body.operation === 'searchReconcile' || body.operation === 'searchClear') {
      this.sessionSearch.markUnsettled()
    }
    if (this.queue.length + this.active.size >= state.AI_VAULT_SERVICE_MAX_CALLS) {
      return Promise.reject(new Error('AI Vault service queue is full.'))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers choose T as the result value of the operation they send.
    return lifecycle.buildAiVaultServicePendingRequest({
      id: this.nextId++,
      body,
      signal,
      scanListener,
      queue: this.queue,
      onCancel: (aborted) =>
        state.cancelAiVaultServiceCall(aborted, {
          queue: this.queue,
          active: this.active,
          child: this.child,
          pump: () => this.pump(),
          onFault: (error) => this.onFault(error)
        }),
      onEnqueued: () => {
        this.sessionSearch.noteInteractiveActivity()
        this.idleRetirement.clear()
        this.pump()
      }
    }) as Promise<T>
  }

  updateSessionSearch(init: AiVaultSessionSearchInit): void {
    if (this.disposed) {
      return
    }
    if (!this.sessionSearch.record(init, this.child)) {
      this.scheduleIdleIfNeeded()
      return
    }
    this.idleRetirement.clear()
    this.startSessionSearchChild()
  }

  clearRestartCircuit(): void {
    this.restartPolicy.clearCircuit()
    this.pump()
  }

  private sendInvalidation = (child: ChildProcess, paths: string[]): Promise<void> =>
    this.invalidations.send(child, paths, {
      busy: () => this.active.size > 0,
      onFault: (error) => this.onFault(error)
    })

  async invalidate(paths: string[]): Promise<void> {
    if (paths.length === 0 || this.disposed) {
      return
    }
    if (!this.child || this.readyWaiter) {
      this.deferredInvalidations.enqueue(paths)
      return
    }
    this.idleRetirement.clear()
    return this.sendInvalidation(this.child, paths)
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.stopForwardingWslNotes()
    this.restartPolicy.dispose()
    this.idleRetirement.clear()
    this.sessionSearch.clearBackgroundReconcile()
    this.deferredInvalidations.clear()
    const error = new Error('AI Vault service client was disposed.')
    lifecycle.disposeAiVaultServiceState({
      active: this.active,
      queue: this.queue,
      readyWaiter: this.readyWaiter,
      error,
      rejectCall: state.rejectAiVaultServiceCall
    })
    this.readyWaiter = null
    this.outOfMemory.rejectAll(error)
    this.invalidations.rejectAll(error)
    this.retireChild()
  }

  private pump(): void {
    if (this.restartPolicy.restartScheduled || this.outOfMemory.pendingVerdict) {
      return
    }
    lifecycle.pumpAiVaultServiceLanes({
      active: this.active,
      queue: this.queue,
      ensureChild: () => this.ensureChild(),
      onDeadline: this.onDeadline,
      onStartFailure: (call, error) => {
        state.requeueOrRejectAiVaultServiceStart(
          call,
          this.queue,
          error,
          !this.disposed && this.restartPolicy.restartScheduled
        )
        this.pump()
      }
    })
    this.startSessionSearchChild()
    this.scheduleIdleIfNeeded()
  }

  /** Restart held indexing children even without queued requests, subject to backoff and the circuit. */
  private startSessionSearchChild(): void {
    if (this.disposed || !this.sessionSearch.holdsChild || this.child || this.readyWaiter) {
      return
    }
    void this.ensureChild().catch((error: unknown) => {
      this.options.onStderr?.(`session search child unavailable: ${errorMessage(error)}`)
    })
  }

  private ensureChild(): Promise<ChildProcess> {
    const verdict = this.outOfMemory.pendingVerdict
    if (verdict) {
      return verdict.then(() =>
        this.disposed
          ? Promise.reject(new Error('AI Vault service client was disposed.'))
          : this.ensureChild()
      )
    }
    if (this.child && !this.readyWaiter) {
      return Promise.resolve(this.child)
    }
    if (this.readyWaiter) {
      return this.readyWaiter.promise
    }
    const startError = this.restartPolicy.startError()
    if (startError) {
      return Promise.reject(startError)
    }
    try {
      return lifecycle.launchAiVaultServiceChild({
        options: this.options,
        afterOutOfMemory: this.outOfMemory.afterOutOfMemory,
        deferredInvalidations: this.deferredInvalidations,
        sessionSearch: this.sessionSearch,
        onCreated: (child, waiter) => {
          this.child = child
          this.readyWaiter = waiter
        },
        onMessage: (message) => this.onMessage(message),
        onFault: (error) => this.onFault(error)
      })
    } catch (error) {
      this.restartPolicy.recordFault(() => this.pump())
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private onMessage(message: unknown): void {
    lifecycle.routeAiVaultServiceChildMessage(message, {
      getChild: () => this.child,
      options: this.options,
      active: this.active,
      onReady: () => {
        lifecycle.settleAiVaultServiceReady({
          child: this.child,
          waiter: this.readyWaiter,
          clearWaiter: () => {
            this.readyWaiter = null
          },
          deferredInvalidations: this.deferredInvalidations,
          send: this.sendInvalidation,
          isDisposed: () => this.disposed
        })
        this.scheduleIdleIfNeeded()
      },
      onSearchState: (idle, status, epoch) => {
        const transition = this.sessionSearch.onSearchState(idle, status, epoch)
        if (transition === 'active') {
          this.idleRetirement.pause()
        } else if (transition !== 'ignored') {
          if (transition === 'settled-changed') {
            this.idleRetirement.clear()
          }
          this.scheduleIdleIfNeeded()
        }
      },
      onInvalidated: (generation) =>
        void (this.invalidations.settle(generation) && this.scheduleIdleIfNeeded()),
      onCallSettled: (lane) => {
        this.active.delete(lane)
        this.pump()
      },
      onFault: (error) => this.onFault(error)
    })
  }

  private readonly onDeadline = (error: Error): void => this.onFault(error, true)

  private onFault(error: Error, retire = false): void {
    const child = this.child
    if (!child) {
      return
    }
    this.child = null
    this.idleRetirement.clear()
    this.sessionSearch.onFault()
    lifecycle.faultAiVaultServiceChild({
      child,
      error,
      retire,
      readyWaiter: this.readyWaiter,
      clearReadyWaiter: () => {
        this.readyWaiter = null
      },
      deferredInvalidations: this.deferredInvalidations,
      restartPolicy: this.restartPolicy,
      outOfMemory: this.outOfMemory,
      invalidations: this.invalidations,
      active: this.active,
      queue: this.queue,
      isDisposed: () => this.disposed,
      pump: () => this.pump()
    })
  }

  private scheduleIdleIfNeeded(): void {
    const idleMs = this.options.idleTimeoutMs ?? state.AI_VAULT_SERVICE_IDLE_TIMEOUT_MS
    this.idleRetirement.schedule(
      this.sessionSearch.holdsChild ||
        this.readyWaiter !== null ||
        this.active.size > 0 ||
        this.queue.length > 0 ||
        this.invalidations.size > 0 ||
        !this.child,
      this.options.shouldReplaceChild?.()
        ? Math.min(idleMs, state.AI_VAULT_SERVICE_REPLACE_IDLE_TIMEOUT_MS)
        : this.sessionSearch.isBackgroundWake
          ? Math.min(idleMs, state.AI_VAULT_SERVICE_BACKGROUND_RECONCILE_IDLE_TIMEOUT_MS)
          : idleMs,
      () => this.retireChild()
    )
  }

  private retireChild(): void {
    this.idleRetirement.clear()
    const child = this.child
    if (!child || this.readyWaiter) {
      return
    }
    this.child = null
    state.retireAiVaultServiceChild(child)
    if (!this.disposed) {
      this.sessionSearch.scheduleBackgroundReconcile(
        this.options.backgroundReconcileMs ?? state.AI_VAULT_SERVICE_BACKGROUND_RECONCILE_MS,
        () => this.startSessionSearchChild(),
        this.options.canWakeInBackground
      )
    }
  }
}
