import type { StoreRuntimeState } from '../store-runtime-state'
import type { PrimaryStateWriteOperations } from './primary-state-writes'
import { drainProfileStateOperations } from './pending-profile-work'

export type PendingProfileStateFlushOptions = {
  signal?: AbortSignal
  drainToStableGeneration?: boolean
  fullCheckpoint?: boolean
  /** Skip complete-profile escalation when the caller only mutated state through tracked store methods. */
  trackedOnly?: boolean
  /** Wait for the profile generation without draining unrelated view or cache writes. */
  profileOnly?: boolean
}

type WriteFlushBarrierOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'admission'
  | 'automationList'
  | 'changes'
  | 'githubCache'
  | 'pendingWork'
  | 'profileStateAuthority'
  | 'saveTimer'
  | 'staleProfileStateTempCleanup'
>

export class WriteFlushBarrierOperations {
  private quitPending = false
  private finalFlush: Promise<void> | null = null
  private bestEffortFinalFlush: Promise<void> | undefined

  constructor(
    private readonly runtime: WriteFlushBarrierOperationsRuntime,
    private readonly writes: PrimaryStateWriteOperations
  ) {}

  flush(): void {
    this.flushImmediate(false)
  }

  /** Immediate flush for callers that already marked every dirty domain through store writers. */
  flushTracked(): void {
    this.flushImmediate(true)
  }

  private flushImmediate(trackedOnly: boolean): void {
    const { runtime, writes } = this
    runtime.automationList.forget()
    if (runtime.admission.isFinalizing) {
      return
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      runtime.changes.recordEditTo()
      void this.flushCurrentState({ drainToStableGeneration: false, trackedOnly }).catch((error) =>
        console.error('[persistence] Failed to flush state:', error)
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
    runtime.githubCache.save()
  }

  flushAsync(): Promise<void> {
    this.bestEffortFinalFlush ??= this.flushFinalOrThrowAsync().catch((error) =>
      console.error('[persistence] Failed to flush final state:', error)
    )
    return this.bestEffortFinalFlush
  }

  flushFinalOrThrowAsync(): Promise<void> {
    const { runtime } = this
    const { admission } = runtime
    if (this.finalFlush) {
      return this.finalFlush
    }
    admission.startQuitFlush()
    this.finalFlush = Promise.resolve(admission.pendingMaintenance)
      .catch((error: unknown) => {
        // Failed maintenance may re-admit unchanged storage before this final checkpoint.
        if (admission.maintenancePending || admission.writesFrozen) {
          throw error
        }
      })
      .then(async () => {
        if (admission.maintenancePending) {
          return
        }
        await drainProfileStateOperations([
          ...runtime.pendingWork.flushes,
          runtime.staleProfileStateTempCleanup,
          runtime.profileStateAuthority?.drainBackups?.(true)
        ])
        await this.flushCurrentState({ final: true })
      })
      .finally(async () => {
        // A rejected drain skips the final save; no retry may outlive quit.
        runtime.githubCache.suspend()
        // Quit is final: nothing may write after it, and no cache save may outlive it.
        await runtime.githubCache.freezeAndDrain()
        await runtime.profileStateAuthority?.close?.()
      })
    return this.finalFlush
  }

  /** Mark quit underway; an aborted quit resumes write-behind with resumeAfterQuitAborted. */
  markQuitPending(): void {
    this.quitPending = true
  }

  /** Resume write-behind persistence after a vetoed/cancelled quit. */
  resumeAfterQuitAborted(): void {
    if (!this.quitPending || this.runtime.admission.quitFlushStarted) {
      return
    }
    this.quitPending = false
    // Re-arm write-behind persistence if an aborted quit cleared the timer while edits remained undurable.
    this.resumeUnsavedChanges()
  }

  /** Leaves no unsaved edit without a timer to save it. */
  private resumeUnsavedChanges(): void {
    const { admission, changes, saveTimer } = this.runtime
    if (!admission.isClosed && !saveTimer.isArmed && !changes.isDurable) {
      this.writes.scheduleWriteBehind()
    }
  }

  flushPendingAsync(): Promise<void> {
    if (this.runtime.admission.isClosed) {
      return Promise.resolve()
    }
    // Best-effort callers must not livelock while the live app keeps mutating state.
    return this.flushCurrentState({ drainToStableGeneration: false }).catch(() => {})
  }

  flushPendingOrThrowAsync(options: PendingProfileStateFlushOptions = {}): Promise<void> {
    if (this.runtime.admission.isClosed) {
      return Promise.reject(new Error('Cannot flush while persistence is finalized'))
    }
    return this.flushCurrentState({
      signal: options.signal,
      drainToStableGeneration: options.drainToStableGeneration,
      fullCheckpoint: options.fullCheckpoint,
      trackedOnly: options.trackedOnly,
      profileOnly: options.profileOnly,
      requireInitialGenerationDurable: true
    })
  }

  async flushCurrentState({
    final = false,
    signal,
    drainToStableGeneration = true,
    requireInitialGenerationDurable = false,
    fullCheckpoint = final,
    trackedOnly = false,
    profileOnly = false
  }: {
    final?: boolean
    signal?: AbortSignal
    drainToStableGeneration?: boolean
    requireInitialGenerationDurable?: boolean
    fullCheckpoint?: boolean
    trackedOnly?: boolean
    profileOnly?: boolean
  }): Promise<void> {
    const { runtime, writes } = this
    const { admission, changes } = runtime
    return runtime.pendingWork.runFlush(async () => {
      const requiredDurableGeneration = requireInitialGenerationDurable ? changes.generation : null
      try {
        for (;;) {
          await writes.waitForAdmittedMutations()

          if (signal?.aborted) {
            throw new Error('Persistence flush aborted')
          }
          runtime.saveTimer.settle()
          const { generation } = changes
          try {
            await writes.enqueueWrite({
              fullCheckpoint,
              skipIfClean: trackedOnly && !fullCheckpoint,
              signal
            })
          } finally {
            if (final || !profileOnly) {
              await (final
                ? runtime.activeViewPreference.flushAsync()
                : runtime.activeViewPreference.flushPendingAsync(signal))
            }
            // Quit and explicit barriers save the cache now (off main, after any save in flight).
            if (final || (requireInitialGenerationDurable && !profileOnly)) {
              // A stalled cache commit must not trip the caller's deadline; it finishes in the background.
              await untilAborted(runtime.githubCache.saveNow(), signal)
            } else {
              runtime.githubCache.save()
            }
            if (final || admission.maintenancePending) {
              await runtime.profileStateAuthority?.drainBackups?.(true)
            }
          }
          if (signal?.aborted) {
            throw new Error('Persistence flush aborted')
          }
          if (!drainToStableGeneration) {
            if (
              requiredDurableGeneration === null ||
              changes.durableGeneration >= requiredDurableGeneration
            ) {
              break
            }
            continue
          }
          if (generation === changes.generation) {
            break
          }
        }
      } catch (error) {
        if (!final) {
          this.resumeUnsavedChanges()
        }
        throw error
      }
    })
  }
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
