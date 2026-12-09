import {
  freezeAndDrainGithubCacheWrites,
  persistGithubCache,
  saveGithubCacheNow,
  suspendGithubCachePersistence
} from '../github-cache/github-cache-persistence'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { PrimaryStateWriteOperations } from './primary-state-writes'
import { enqueueWrite, scheduleWriteBehindFlush } from './primary-state-writes'
import { markNonLayoutSessionWrite } from './primary-state-write-runtime'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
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
  | 'lastNonLayoutSessionWriteGeneration'
  | 'writeTimer'
  | 'writeTimerKind'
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
      markNonLayoutSessionWrite(runtime)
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
    persistGithubCache(runtime)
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
        // A rejected drain skips the final save; no retry may outlive quit.
        suspendGithubCachePersistence(runtime)
        // Quit is final: nothing may write after it, and no cache save may outlive it.
        await freezeAndDrainGithubCacheWrites(runtime)
        if (runtime.profileStateAuthority?.asynchronous) {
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
    // Re-arm write-behind persistence if an aborted quit cleared the timer while edits remained undurable.
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      !runtime.writesFrozen &&
      !runtime.profileMaintenancePending &&
      !runtime.writeTimer &&
      runtime.lastDurableWriteGeneration < runtime.writeGeneration
    ) {
      scheduleWriteBehindFlush(writes)
    }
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
    try {
      for (;;) {
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          await writes.waitForAdmittedMutations()
        }
        if (signal?.aborted) {
          throw new Error('Persistence flush aborted')
        }
        if (runtime.writeTimer) {
          clearTimeout(runtime.writeTimer)
          runtime.writeTimer = null
        }
        runtime.writeTimerKind = null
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
          // Quit and explicit barriers save the cache now (off main, after any save in flight).
          if (final || requireInitialGenerationDurable) {
            // A stalled cache commit must not trip the caller's deadline; it finishes in the background.
            await untilAborted(saveGithubCacheNow(runtime), signal)
          } else {
            persistGithubCache(runtime)
          }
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
    } catch (error) {
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        !final &&
        !runtime.quitFlushStarted &&
        !runtime.profileMaintenancePending &&
        !runtime.writesFrozen &&
        !runtime.writeTimer &&
        runtime.lastDurableWriteGeneration < runtime.writeGeneration
      ) {
        scheduleWriteBehindFlush(writes)
      }
      throw error
    }
  })
}

/** Resolves when `work` settles or `signal` aborts, whichever is first; never rejects. */
function untilAborted(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) {
    return work
  }
  return new Promise((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done)
      resolve()
    }
    if (signal.aborted) {
      done()
      return
    }
    signal.addEventListener('abort', done, { once: true })
    void work.then(done, done)
  })
}
