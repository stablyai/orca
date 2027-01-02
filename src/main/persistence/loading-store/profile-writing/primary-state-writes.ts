import { noteRequestWrite } from '../../request-write-scope'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'
import type {
  PrimaryStateWriteOperationsContext,
  PrimaryStateWriteOperationsRuntime
} from './primary-state-write-context'
import { writeToDiskSync } from './primary-state-write-sync'
import { writePrimaryStateToDiskAsync } from './primary-state-write-worker'
import type {
  DurableMutationOptions,
  DurableProfileStateMutation,
  RunDurableMutationFn
} from '../store-runtime-state'
import {
  assertAuthorityWritableForWriteBehind,
  enqueueBatchableDurableMutation,
  executeWriteBehindMutation,
  scheduleWriteBehindTimer,
  shouldRetryFailedWriteBehind
} from './primary-state-write-behind'
import { notifyWorkspaceSessionOperationEnded } from '../workspace-sessions/workspace-session-write-listeners'
import {
  MAX_DURABLE_MUTATION_BATCH_APPLY_MS,
  MAX_DURABLE_MUTATION_BATCH_SIZE
} from './durable-mutation-batch'
import {
  executeSingleDurableMutation,
  type DurableMutationBatchRunner
} from './durable-mutation-single'
import { ProfileWriteQueue } from './profile-write-queue'

export { MAX_DURABLE_MUTATION_BATCH_APPLY_MS, MAX_DURABLE_MUTATION_BATCH_SIZE }

type EnqueueWriteOptions = {
  background?: boolean
  fullCheckpoint?: boolean
  skipIfClean?: boolean
  signal?: AbortSignal
}

export class PrimaryStateWriteOperations {
  private readonly context: PrimaryStateWriteOperationsContext
  /** See WriteSchedulingOperations.saveUserChangesAtOnce. */
  savesUserChangesAtOnce = false
  private scheduledSave: Promise<void> | undefined

  constructor(
    runtime: PrimaryStateWriteOperationsRuntime,
    serialization: StateSerializationSecretHandlingOperations
  ) {
    const queue = new ProfileWriteQueue(runtime.pendingWork)
    this.context = { runtime, serialization, queue }
  }

  flushOrThrow(): void {
    const { runtime } = this.context
    if (runtime.admission.isFinalizing) {
      throw new Error('Cannot synchronously flush after final persistence has started')
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      throw new Error('Live profile persistence requires an awaited flush')
    }
    runtime.saveTimer.settle()
    runtime.changes.recordEditTo()
    writeToDiskSync(this.context)
  }

  /** Wait for any queued save-first/write-behind memory admissions to settle before flushing. */
  waitForAdmittedMutations(): Promise<void> {
    return this.context.queue.admissions ?? Promise.resolve()
  }

  flushActiveViewPreferenceOrThrow(): void {
    const { admission, activeViewPreference } = this.context.runtime
    if (admission.maintenancePending) {
      throw new Error('Cannot flush active-view persistence during profile maintenance')
    }
    activeViewPreference.flushOrThrow()
  }

  /** A miss must still enqueue synchronously, before any later mutation. */
  tryReadDuringBackgroundSnapshot<T>(read: () => T | undefined): Promise<T> | undefined {
    const { queue, runtime } = this.context
    const { admission, profileStateAuthority } = runtime
    if (
      !queue.onlyBackgroundSnapshotsPending ||
      admission.isClosed ||
      admission.quitPending ||
      admission.mutationPhase ||
      !profileStateAuthority?.asynchronous
    ) {
      return undefined
    }
    let value: T | undefined
    try {
      assertAuthorityWritableForWriteBehind(profileStateAuthority)
      value = read()
    } catch {
      return undefined
    }
    if (value === undefined) {
      return undefined
    }
    notifyWorkspaceSessionOperationEnded(runtime, [])
    return Promise.resolve(value)
  }

  /** Use persist:false for expected refusal; thrown mutations freeze saving to protect partial state. */
  readonly runDurableMutation: RunDurableMutationFn = <T>(
    mutate: () => DurableProfileStateMutation<T>,
    options?: DurableMutationOptions
  ): Promise<T> => {
    const { context } = this
    const { queue } = context
    if (context.runtime.admission.isClosed) {
      return Promise.reject(new Error('Cannot mutate finalized profile persistence'))
    }
    if (options && 'writeBehind' in options && options.writeBehind) {
      return executeWriteBehindMutation({
        context,
        mutate,
        runAdmittedCallback: (callback) =>
          this.runAdmittedMutationCallback('mutate', callback, (result) => result),
        scheduleFlush: () => this.scheduleWriteBehind()
      })
    }
    const keepOnWriteFailure = options?.keepOnWriteFailure === true
    const runner: DurableMutationBatchRunner = {
      runAdmittedCallback: (phase, callback, writtenOf) =>
        this.runAdmittedMutationCallback(phase, callback, writtenOf),
      writeAsync: () => writePrimaryStateToDiskAsync(context)
    }
    if (!options?.batchable && !keepOnWriteFailure) {
      const write = queue.enqueue(
        () => executeSingleDurableMutation(context, mutate, runner),
        queue.admissions
      )
      queue.trackAdmission(write)
      noteRequestWrite(write)
      return write
    }
    return enqueueBatchableDurableMutation({ context, mutate, keepOnWriteFailure, runner })
  }

  private runAdmittedMutationCallback<T>(
    phase: 'mutate' | 'rollback',
    callback: () => T,
    /** Rollback may write any partition; normal mutation reports its written hosts. */
    writtenOf: (
      result: T
    ) => Pick<
      DurableProfileStateMutation<unknown>,
      'writtenHostIds' | 'writtenWorkspaces'
    > = () => ({})
  ): T {
    const { runtime } = this.context
    let result: T | undefined
    try {
      // Finalization drains admitted mutations; the disk wait must not admit new snapshots.
      result = runtime.admission.duringMutation(phase, callback)
      return result
    } finally {
      // Durable writers may edit sessions without scheduling a save; a rollback republishes.
      const written = result === undefined ? {} : writtenOf(result)
      notifyWorkspaceSessionOperationEnded(
        runtime,
        written.writtenHostIds ?? null,
        written.writtenWorkspaces
      )
    }
  }

  /** After a failed save, only its backoff or a later timer may try again. */
  get maySaveAtOnce(): boolean {
    return this.savesUserChangesAtOnce && this.context.runtime.changes.failingSince === null
  }

  /** The save a timer or a person's change asked for: skipped when nothing is unsaved, retried when it fails. */
  flushScheduled(): void {
    const save = this.enqueueWrite({ skipIfClean: true, background: true })
    // A save it joined already has someone to retry it.
    if (save === this.scheduledSave) {
      return
    }
    this.scheduledSave = save
    void save.catch((error) => {
      if (shouldRetryFailedWriteBehind(this.context, error)) {
        this.scheduleWriteBehind(true)
      }
    })
  }

  scheduleWriteBehind(retry = false): void {
    scheduleWriteBehindTimer(this.context, () => this.flushScheduled(), retry)
  }

  enqueueWrite(options: EnqueueWriteOptions = {}): Promise<void> {
    const { context } = this
    const { runtime, queue } = context
    const { changes } = runtime
    const { signal } = options
    const wholeSessions = options.fullCheckpoint === true
    const joinable =
      (runtime.profileStateAuthority?.asynchronous === true || this.savesUserChangesAtOnce) &&
      !options.fullCheckpoint &&
      !signal
    const completion = queue.enqueueSnapshot(
      {
        background: options.background === true,
        joinable,
        joinsAnyWaiting: options.background === true && this.savesUserChangesAtOnce,
        skipIfClean: options.skipIfClean === true,
        allDomains: wholeSessions
      },
      async (capture) => {
        if (joinable) {
          await capture.pendingSnapshotFileWork
        }
        if (signal?.aborted) {
          throw new Error('Persistence flush aborted')
        }
        if (
          capture.skipIfClean &&
          changes.dirtyDomains?.size === 0 &&
          !runtime.automationRunsChanges.hasPendingPatch() &&
          changes.isDurable
        ) {
          return
        }
        // Earlier writes may clear dirty domains before this full checkpoint runs.
        if (capture.allDomains) {
          changes.markEverything()
        }
        await writePrimaryStateToDiskAsync(context, { wholeSessions })
        queue.forgetFailures()
      }
    )
    // Caller cancellation must not discard an admitted write or its acknowledgement/order.
    return waitForPromiseWithSignal(completion, signal)
  }

  /** Runs after every write queued so far; no later write can join one queued before it. */
  enqueueOperation<T>(operation: () => Promise<T>): Promise<T> {
    return this.context.queue.enqueue(operation)
  }
}
