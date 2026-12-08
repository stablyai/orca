import {
  persistGithubCache,
  suspendGithubCachePersistence
} from '../github-cache/github-cache-persistence'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { PrimaryStateWriteOperations } from './primary-state-writes'
import { enqueueWrite } from './primary-state-writes'
import { drainProfileStateOperations, runProfileStateFlush } from './profile-state-flush-lifetime'
import type { PendingProfileStateFlushOptions } from './profile-state-flush-lifetime'
import {
  clearSaveBaselineAuditTimer,
  resumeSaveBaselineAuditIfIdle
} from './save-baseline-idle-audit'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'

type WriteFlushBarrierOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'automationListProjectionCache'
  | 'dataFile'
  | 'firstPendingSaveAt'
  | 'githubCacheDirty'
  | 'githubCachePersistedAt'
  | 'githubCacheLegacyFileHash'
  | 'githubCachePersistenceDisabled'
  | 'githubCachePersistTimer'
  | 'githubCacheRetryDelayMs'
  | 'githubCacheRows'
  | 'lastDurableWriteGeneration'
  | 'pendingProfileFlushes'
  | 'pendingProfileMaintenance'
  | 'profileMaintenancePending'
  | 'profileStateAuthority'
  | 'quitFlushPromise'
  | 'quitPending'
  | 'quitFlushStarted'
  | 'staleProfileStateTempCleanup'
  | 'state'
  | 'writeGeneration'
  | 'writeTimer'
  | 'saveBaselineAuditTimer'
  | 'writesFrozen'
>

const writeFlushBarrierOperationsContext = Symbol('WriteFlushBarrierOperations')
type WriteFlushBarrierOperationsContext = {
  runtime: WriteFlushBarrierOperationsRuntime
  writes: PrimaryStateWriteOperations
  auditContext?: PrimaryStateWriteOperationsContext
  bestEffortFinalFlush?: Promise<void>
}

export class WriteFlushBarrierOperations {
  readonly [writeFlushBarrierOperationsContext]: WriteFlushBarrierOperationsContext

  constructor(
    runtime: WriteFlushBarrierOperationsRuntime,
    writes: PrimaryStateWriteOperations,
    auditContext?: PrimaryStateWriteOperationsContext
  ) {
    this[writeFlushBarrierOperationsContext] = { runtime, writes, auditContext }
  }

  flush(): void {
    this.flushImmediate(false)
  }

  /** Immediate flush for callers that already marked every dirty domain through store writers. */
  flushTracked(): void {
    this.flushImmediate(true)
  }

  private flushImmediate(trackedOnly: boolean): void {
    const { runtime, writes } = this[writeFlushBarrierOperationsContext]
    runtime.automationListProjectionCache = null
    if (runtime.quitFlushStarted || runtime.profileMaintenancePending) {
      return
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      runtime.writeGeneration++
      void flushCurrentStateAsync(this, { drainToStableGeneration: false, trackedOnly }).catch(
        (error) => console.error('[persistence] Failed to flush state:', error)
      )
      return
    }
    try {
      writes.flushOrThrow()
    } catch (err) {
      console.error('[persistence] Failed to flush state:', err)
    }
    try {
      writes.flushActiveViewPreferenceOrThrow()
    } catch (err) {
      console.error('[active-view] Failed to flush preference:', err)
    }
    persistGithubCache(runtime, 'routine')
  }

  flushAsync(): Promise<void> {
    const context = this[writeFlushBarrierOperationsContext]
    context.bestEffortFinalFlush ??= this.flushFinalOrThrowAsync().catch((error) =>
      console.error('[persistence] Failed to flush final state:', error)
    )
    return context.bestEffortFinalFlush
  }

  flushFinalOrThrowAsync(): Promise<void> {
    const { runtime } = this[writeFlushBarrierOperationsContext]
    if (runtime.quitFlushPromise) {
      return runtime.quitFlushPromise
    }
    runtime.quitFlushStarted = true
    clearSaveBaselineAuditTimer(runtime)
    runtime.quitFlushPromise = Promise.resolve(runtime.pendingProfileMaintenance)
      .catch((error: unknown) => {
        // Failed maintenance may re-admit unchanged storage before this final checkpoint.
        if (runtime.profileMaintenancePending || runtime.writesFrozen) {
          throw error
        }
      })
      .then(async () => {
        if (runtime.profileMaintenancePending) {
          return
        }
        await drainProfileStateOperations([
          ...runtime.pendingProfileFlushes,
          runtime.staleProfileStateTempCleanup,
          runtime.profileStateAuthority?.drainBackups?.(true)
        ])
        await flushCurrentStateAsync(this, { final: true })
      })
      .finally(async () => {
        // A rejected drain skips the final save, which would otherwise close the cache handle.
        suspendGithubCachePersistence(runtime)
        if (runtime.profileStateAuthority?.asynchronous) {
          runtime.writesFrozen = true
          await runtime.profileStateAuthority.close()
        }
      })
    return runtime.quitFlushPromise
  }

  /** Suspend save-baseline entry hashing while quit is underway; mark skipped domains stale so abort reseeds. */
  suspendSaveBaselineHashingForQuit(): void {
    const { runtime } = this[writeFlushBarrierOperationsContext]
    runtime.quitPending = true
    clearSaveBaselineAuditTimer(runtime)
  }

  /** Resume sliced save-baseline entry-hash seeding and idle auditing after a vetoed/cancelled quit. */
  resumeSaveBaselineHashingAfterQuitAborted(): void {
    const { runtime, writes, auditContext } = this[writeFlushBarrierOperationsContext]
    if (!runtime.quitPending || runtime.quitFlushStarted) {
      return
    }
    runtime.quitPending = false
    if (auditContext) {
      resumeSaveBaselineAuditIfIdle(auditContext, () => {
        void enqueueWrite(writes, { skipIfClean: true }).catch(() => {})
      })
    }
  }

  flushPendingAsync(): Promise<void> {
    const { runtime } = this[writeFlushBarrierOperationsContext]
    if (runtime.writesFrozen || runtime.quitFlushStarted || runtime.profileMaintenancePending) {
      return Promise.resolve()
    }
    // Best-effort callers must not livelock while the live app keeps mutating state.
    return flushCurrentStateAsync(this, { drainToStableGeneration: false }).catch(() => {})
  }

  flushPendingOrThrowAsync(options: PendingProfileStateFlushOptions = {}): Promise<void> {
    const { runtime } = this[writeFlushBarrierOperationsContext]
    if (runtime.writesFrozen || runtime.profileMaintenancePending || runtime.quitFlushStarted) {
      return Promise.reject(new Error('Cannot flush while persistence is finalized'))
    }
    return flushCurrentStateAsync(this, {
      signal: options.signal,
      drainToStableGeneration: options.drainToStableGeneration,
      fullCheckpoint: options.fullCheckpoint,
      trackedOnly: options.trackedOnly,
      skipEntryHashing: options.skipEntryHashing,
      requireInitialGenerationDurable: true
    })
  }
}

export async function flushCurrentStateAsync(
  owner: WriteFlushBarrierOperations,
  {
    final = false,
    signal,
    drainToStableGeneration = true,
    requireInitialGenerationDurable = false,
    fullCheckpoint = final,
    trackedOnly = false,
    skipEntryHashing = false
  }: {
    final?: boolean
    signal?: AbortSignal
    drainToStableGeneration?: boolean
    requireInitialGenerationDurable?: boolean
    fullCheckpoint?: boolean
    trackedOnly?: boolean
    skipEntryHashing?: boolean
  }
): Promise<void> {
  const { runtime, writes } = owner[writeFlushBarrierOperationsContext]
  return runProfileStateFlush(runtime, async () => {
    const requiredDurableGeneration = requireInitialGenerationDurable
      ? runtime.writeGeneration
      : null
    for (;;) {
      if (signal?.aborted) {
        throw new Error('Persistence flush aborted')
      }
      if (runtime.writeTimer) {
        clearTimeout(runtime.writeTimer)
        runtime.writeTimer = null
      }
      runtime.firstPendingSaveAt = null
      const generation = runtime.writeGeneration
      try {
        await enqueueWrite(writes, {
          fullCheckpoint,
          skipIfClean: trackedOnly && !fullCheckpoint,
          signal,
          skipEntryHashing
        })
      } finally {
        await (final
          ? runtime.activeViewPreference.flushAsync()
          : runtime.activeViewPreference.flushPendingAsync(signal))
        // Quit and explicit barriers save the cache now; best-effort flushes may wait.
        persistGithubCache(
          runtime,
          final || requireInitialGenerationDurable ? 'barrier' : 'routine'
        )
        if (final || runtime.profileMaintenancePending) {
          await runtime.profileStateAuthority?.drainBackups?.(true)
        }
      }
      if (signal?.aborted) {
        throw new Error('Persistence flush aborted')
      }
      if (!drainToStableGeneration) {
        if (
          requiredDurableGeneration === null ||
          runtime.lastDurableWriteGeneration >= requiredDurableGeneration
        ) {
          break
        }
        continue
      }
      if (generation === runtime.writeGeneration) {
        break
      }
    }
  })
}
