import { createAiVaultScanCancelledError } from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { AiVaultSearchStatus } from '#shared/ai-vault/search/ai-vault-search-types'
import { withinSessionSearchDeadline } from '../../ai-vault-search/session-search-request-deadline'
import type { SessionSearchIndexerOptions } from '../../ai-vault-search/indexing/session-search-indexer-options'
import { unavailableSessionSearchStatus } from '#shared/ai-vault/search/ai-vault-search-unavailable-status'
import { parseAiVaultSearchRequest } from '#shared/ai-vault/search/ai-vault-search-request-parse'
import { SessionSearchInstance } from '../../ai-vault-search/session-search-instance'
import { SessionSearchDirectStore } from '../../ai-vault-search/storage/session-search-direct-store'
import {
  sameSessionSearchRoots,
  type SessionSearchScanRoots
} from '../../ai-vault-search/discovery/session-search-scan-roots'
import { isSqliteAvailable } from '../../sqlite/sync-database'
import type {
  AiVaultServiceRequest,
  AiVaultServiceResultValue,
  AiVaultSessionSearchInit
} from './session-scanner-service-protocol'

type SearchOperation = Extract<
  AiVaultServiceRequest,
  { operation: 'searchSessions' | 'searchStatus' | 'searchReconcile' | 'searchClear' }
>

// Wait for the fast recent-files cold catch-up pass (usually <60ms even at 30k files) before querying.
const COLD_SEARCH_CATCHUP_BUDGET_MS = 2_000

export type SessionScannerSearchStateEvent = {
  idle: boolean
  status: AiVaultSearchStatus
  epoch: number
}

/** Keep indexing with transcript readers; callers access the database through service IPC. */
export class SessionScannerServiceSearch {
  private transition = Promise.resolve()
  private applying = 0
  private enabled = false
  private epoch = 0
  private activeEpoch = 0
  private initialSweepActive = false
  private coldCatchupPending = false
  private coldCatchupTimedOut = false
  private instance: SessionSearchInstance | null = null
  private databasePath: string | null = null
  private roots: SessionSearchScanRoots | null = null

  constructor(
    private readonly resolveRoots?: SessionSearchIndexerOptions['resolveRoots'],
    private readonly onSearchState?: (event: SessionScannerSearchStateEvent) => void
  ) {}

  get isIdle(): boolean {
    return this.applying === 0 && !(this.instance?.isPassing ?? false)
  }

  trimIdleCaches(): void {
    this.instance?.trimIdleCaches()
  }

  apply(init: AiVaultSessionSearchInit): Promise<void> {
    const epoch = init.epoch ?? ++this.epoch
    this.epoch = epoch
    this.enabled = init.settings.enabled
    this.applying++
    const operation = this.transition.then(() => this.applySettings(init, epoch))
    this.transition = operation
      .catch((error: unknown) => {
        console.warn('[ai-vault-search]', error)
        if (this.epoch === epoch) {
          this.initialSweepActive = false
          this.coldCatchupPending = false
          this.coldCatchupTimedOut = false
          this.onSearchState?.({
            idle: true,
            status: { ...unavailableSessionSearchStatus(), enabled: init.settings.enabled },
            epoch
          })
        }
      })
      .finally(() => {
        this.applying--
      })
    return this.transition
  }

  private async applySettings(init: AiVaultSessionSearchInit, epoch: number): Promise<void> {
    if (!isSqliteAvailable()) {
      if (this.epoch === epoch) {
        this.onSearchState?.({
          idle: true,
          status: { ...unavailableSessionSearchStatus(), enabled: init.settings.enabled },
          epoch
        })
      }
      return
    }
    if (this.instance && this.databasePath !== init.databasePath) {
      await this.closeInstance()
    }
    if (this.instance && this.roots && !sameSessionSearchRoots(this.roots, init.roots)) {
      // Refresh fallback roots for callers without a resolver.
      await this.closeInstance()
    }
    this.databasePath = init.databasePath
    this.roots = init.roots
    this.instance ??= new SessionSearchInstance({
      databasePath: init.databasePath,
      roots: init.roots,
      resolveRoots: this.resolveRoots,
      recentBeforeInitialSweep: true,
      createStore: ({ databasePath, onError, onInvalidated }) =>
        new SessionSearchDirectStore(databasePath, onError, onInvalidated),
      onPassStarted: (status) => {
        if (this.activeEpoch === this.epoch) {
          this.onSearchState?.({ idle: false, status, epoch: this.activeEpoch })
        }
      },
      onStatusSettled: (status) => {
        if (status.lastSweepCompletedAt !== null) {
          this.initialSweepActive = false
        }
        this.coldCatchupPending = false
        this.coldCatchupTimedOut = false
        if (this.activeEpoch === this.epoch) {
          this.onSearchState?.({
            idle: isSessionSearchStatusSettled(status),
            status,
            epoch: this.activeEpoch
          })
        }
      }
    })
    this.activeEpoch = epoch
    this.initialSweepActive = init.settings.enabled
    this.coldCatchupPending = init.settings.enabled
    this.coldCatchupTimedOut = false
    await this.instance.apply(init.settings)
    if ((!init.settings.enabled || !this.instance.running) && this.epoch === epoch) {
      this.initialSweepActive = false
      this.coldCatchupPending = false
      this.coldCatchupTimedOut = false
      this.onSearchState?.({
        idle: true,
        status: { ...unavailableSessionSearchStatus(), enabled: init.settings.enabled },
        epoch
      })
    }
  }

  handles(request: AiVaultServiceRequest): request is SearchOperation {
    return (
      request.operation === 'searchSessions' ||
      request.operation === 'searchStatus' ||
      request.operation === 'searchReconcile' ||
      request.operation === 'searchClear'
    )
  }

  async execute(
    request: SearchOperation,
    signal?: AbortSignal
  ): Promise<AiVaultServiceResultValue> {
    const instance = this.instance
    if (request.operation === 'searchStatus') {
      if (!this.enabled) {
        return { operation: 'searchStatus', value: unavailableSessionSearchStatus() }
      }
      if (instance) {
        return {
          operation: 'searchStatus',
          value: { ...(await instance.status()), enabled: true }
        }
      }
      return {
        operation: 'searchStatus',
        value: {
          ...unavailableSessionSearchStatus(),
          enabled: true,
          ...(this.applying > 0 ? { phase: 'indexing', messagesIndexed: 0 } : {})
        }
      }
    }
    if (request.operation === 'searchReconcile') {
      await withinSessionSearchDeadline(
        this.transition.then(() =>
          this.instance?.reconcile(signal, { joinInitialSweep: this.initialSweepActive })
        ),
        signal
      )
      return { operation: 'searchReconcile', value: null }
    }
    if (request.operation === 'searchClear') {
      if (!instance && !this.applying) {
        throw new Error('Agent Session History search is not available.')
      }
      await withinSessionSearchDeadline(
        this.transition.then(() => {
          if (!this.instance) {
            throw new Error('Agent Session History search is not available.')
          }
          return this.instance.clear(signal)
        }),
        signal
      )
      // Emit idle:false before result so FIFO IPC order overrides any pre-clear idle:true message.
      if (this.enabled && this.activeEpoch === this.epoch) {
        this.onSearchState?.({
          idle: false,
          status: (await this.instance?.status()) ?? unavailableSessionSearchStatus(),
          epoch: this.activeEpoch
        })
      }
      return { operation: 'searchClear', value: null }
    }
    if (this.enabled && (this.applying > 0 || !this.instance)) {
      await withinSessionSearchDeadline(this.transition, signal)
    }
    const liveInstance = this.instance
    if (!this.enabled) {
      return { operation: 'searchSessions', value: { kind: 'unavailable', reason: 'disabled' } }
    }
    if (!liveInstance) {
      return { operation: 'searchSessions', value: { kind: 'unavailable', reason: 'not-ready' } }
    }
    let catchupTimedOut = this.coldCatchupPending && this.coldCatchupTimedOut
    if (this.coldCatchupPending && !this.coldCatchupTimedOut) {
      const caughtUp = await awaitColdSearchCatchup(
        liveInstance.coldCatchupSettled(),
        COLD_SEARCH_CATCHUP_BUDGET_MS,
        signal
      )
      if (!caughtUp && this.coldCatchupPending) {
        this.coldCatchupTimedOut = true
        catchupTimedOut = true
      }
    }
    const value = await liveInstance.search(
      parseAiVaultSearchRequest(request.request),
      request.hostScope,
      signal
    )
    return {
      operation: 'searchSessions',
      value:
        catchupTimedOut && value.kind === 'results'
          ? { ...value, truncated: { ...value.truncated, freshness: true } }
          : value
    }
  }

  close(): Promise<void> {
    return (this.transition = this.transition.then(() => this.closeInstance()))
  }

  private async closeInstance(): Promise<void> {
    this.initialSweepActive = false
    this.coldCatchupPending = false
    this.coldCatchupTimedOut = false
    const retired = this.instance?.close()
    this.instance = null
    this.databasePath = null
    this.roots = null
    await retired
  }
}

export function isSessionSearchStatusSettled(status: AiVaultSearchStatus): boolean {
  return (
    status.enabled &&
    status.filesDue === 0 &&
    status.lastSweepCompletedAt !== null &&
    (status.phase === 'current' || status.phase === 'degraded')
  )
}

function awaitColdSearchCatchup(
  settled: Promise<void>,
  budgetMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.reject(createAiVaultScanCancelledError())
  }
  return new Promise<boolean>((resolve, reject) => {
    let done = false
    const finish = (result: boolean, error?: Error): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) {
        reject(error)
      } else {
        resolve(result)
      }
    }
    const onAbort = (): void => finish(false, createAiVaultScanCancelledError())
    const timer = setTimeout(() => finish(false), budgetMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    void settled.then(
      () => finish(true),
      () => finish(true)
    )
  })
}
