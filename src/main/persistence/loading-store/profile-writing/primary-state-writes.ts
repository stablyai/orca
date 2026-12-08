import { noteRequestWrite } from '../../request-write-scope'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  parseCodexResetCreditAttemptLedger,
  type CodexResetCreditAttemptLedger
} from '../../../../shared/agent-accounts/codex/codex-reset-credit-attempt-ledger'
import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'
import type {
  EnqueueWriteOptions,
  PrimaryStateWriteOperationsContext,
  QueuedDurableMutationBatch,
  QueuedDurableMutationEntry,
  WriteToDiskAsyncOptions
} from './primary-state-write-context'
import { writeToDiskSync } from './primary-state-write-sync'
import { writeProfileStateInWorkerWithSealing } from './primary-state-write-worker'
import type {
  BatchableDurableMutationOptions,
  BatchableDurableProfileStateMutation,
  DurableMutationOptions,
  DurableProfileStateMutation,
  KeepOnWriteFailureDurableMutationOptions,
  SoloDurableMutationOptions
} from '../store-runtime-state'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { notifyWorkspaceSessionOperationEnded } from '../workspace-sessions/workspace-session-write-listeners'
import {
  canJoinDurableMutationBatch,
  executeDurableMutationBatch,
  MAX_DURABLE_MUTATION_BATCH_APPLY_MS,
  MAX_DURABLE_MUTATION_BATCH_SIZE
} from './durable-mutation-batch'
import {
  executeSingleDurableMutation,
  type DurableMutationBatchRunner
} from './durable-mutation-single'

export { MAX_DURABLE_MUTATION_BATCH_APPLY_MS, MAX_DURABLE_MUTATION_BATCH_SIZE }

const primaryStateWriteOperationsContext = Symbol('PrimaryStateWriteOperations')
export class PrimaryStateWriteOperations {
  readonly [primaryStateWriteOperationsContext]: PrimaryStateWriteOperationsContext

  constructor(
    runtime: PrimaryStateWriteOperationsRuntime,
    serialization: StateSerializationSecretHandlingOperations
  ) {
    this[primaryStateWriteOperationsContext] = { runtime, serialization }
  }

  flushOrThrow(): void {
    const context = this[primaryStateWriteOperationsContext]
    const { runtime } = context
    if (runtime.quitFlushStarted || runtime.profileMaintenancePending) {
      throw new Error('Cannot synchronously flush after final persistence has started')
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      throw new Error('Live profile persistence requires an awaited flush')
    }
    if (runtime.writeTimer) {
      clearTimeout(runtime.writeTimer)
      runtime.writeTimer = null
    }
    runtime.firstPendingSaveAt = null
    runtime.writeGeneration++
    writeToDiskSync(context)
  }

  flushActiveViewPreferenceOrThrow(): void {
    if (this[primaryStateWriteOperationsContext].runtime.profileMaintenancePending) {
      throw new Error('Cannot flush active-view persistence during profile maintenance')
    }
    this[primaryStateWriteOperationsContext].runtime.activeViewPreference.flushOrThrow()
  }

  /** Use persist:false for expected refusal; thrown mutations freeze saving to protect partial state. */
  runDurableMutation<T>(
    mutate: () => BatchableDurableProfileStateMutation<T>,
    options: BatchableDurableMutationOptions
  ): Promise<T>
  runDurableMutation<T>(
    mutate: () => DurableProfileStateMutation<T>,
    options?: SoloDurableMutationOptions | KeepOnWriteFailureDurableMutationOptions
  ): Promise<T>
  runDurableMutation<T>(
    mutate: () => BatchableDurableProfileStateMutation<T>,
    options?: DurableMutationOptions
  ): Promise<T>
  runDurableMutation<T>(
    mutate: () => DurableProfileStateMutation<T>,
    options?: DurableMutationOptions
  ): Promise<T> {
    const context = this[primaryStateWriteOperationsContext]
    const { runtime } = context
    if (runtime.writesFrozen || runtime.quitFlushStarted || runtime.profileMaintenancePending) {
      return Promise.reject(new Error('Cannot mutate finalized profile persistence'))
    }
    const keepOnWriteFailure = options?.keepOnWriteFailure === true
    const runner: DurableMutationBatchRunner = {
      runAdmittedCallback: (phase, callback, writtenOf) =>
        this.runAdmittedMutationCallback(phase, callback, writtenOf),
      writeAsync: () => writeToDiskAsync(this)
    }
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || (!options?.batchable && !keepOnWriteFailure)) {
      const write = enqueuePrimaryStateOperation(this, () =>
        executeSingleDurableMutation(context, mutate, runner)
      )
      noteRequestWrite(write)
      return write
    }
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const write = new Promise<T>((accept, refuse) => {
      resolve = accept
      reject = refuse
    })
    const entry: QueuedDurableMutationEntry = {
      admit: (run) => {
        const mutation = run(mutate)
        return {
          persist: mutation.persist,
          rollback: mutation.rollback,
          resolve: () => resolve(mutation.value)
        }
      },
      reject
    }
    const openBatch = context.queuedMutationBatch
    if (canJoinDurableMutationBatch(openBatch, keepOnWriteFailure)) {
      openBatch.entries.push(entry)
      // Late joiners must still wait for snapshot file work staged after the batch opened.
      if (runtime.pendingSnapshotFileWork) {
        openBatch.pendingSnapshotFileWork = runtime.pendingSnapshotFileWork
      }
    } else {
      const batch: QueuedDurableMutationBatch = {
        entries: [entry],
        keepOnWriteFailure,
        pendingSnapshotFileWork: runtime.pendingSnapshotFileWork
      }
      enqueuePrimaryStateOperation(this, () => executeDurableMutationBatch(context, batch, runner))
      context.queuedMutationBatch = batch
    }
    noteRequestWrite(write)
    return write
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
    const { runtime } = this[primaryStateWriteOperationsContext]
    // Finalization drains admitted mutations; the disk wait must not admit new snapshots.
    runtime.durableMutationPhase = phase
    let result: T | undefined
    try {
      result = callback()
      return result
    } finally {
      runtime.durableMutationPhase = null
      // Durable writers may edit sessions without scheduling a save; a rollback republishes.
      const written = result === undefined ? {} : writtenOf(result)
      notifyWorkspaceSessionOperationEnded(
        runtime,
        written.writtenHostIds ?? null,
        written.writtenWorkspaces
      )
    }
  }

  getCodexResetCreditAttemptLedger(): CodexResetCreditAttemptLedger {
    return parseCodexResetCreditAttemptLedger(
      this[primaryStateWriteOperationsContext].runtime.state.codexResetCreditAttemptLedger
    )
  }

  replaceCodexResetCreditAttemptLedgerAndFlush(
    ledger: CodexResetCreditAttemptLedger
  ): Promise<void> {
    const { runtime } = this[primaryStateWriteOperationsContext]
    const next = parseCodexResetCreditAttemptLedger(ledger)
    return this.runDurableMutation(() => {
      const previous = runtime.state.codexResetCreditAttemptLedger
      runtime.state.codexResetCreditAttemptLedger = next
      runtime.dirtyProfileStateDomains?.add('codexResetCreditAttemptLedger')
      return {
        value: undefined,
        rollback: () => {
          if (runtime.state.codexResetCreditAttemptLedger === next) {
            runtime.state.codexResetCreditAttemptLedger = previous
          }
        }
      }
    })
  }
}

export function enqueueWrite(
  owner: PrimaryStateWriteOperations,
  options: EnqueueWriteOptions = {}
): Promise<void> {
  const context = owner[primaryStateWriteOperationsContext]
  const { runtime } = context
  const batchable =
    runtime.profileStateAuthority?.asynchronous && !options.fullCheckpoint && !options.signal
  const queued = context.queuedSnapshot
  if (batchable && queued) {
    queued.capture.skipIfClean &&= options.skipIfClean === true
    // Explicit flushes must still save every domain for getter edits outside tracked domains.
    queued.capture.allDomains ||= !queued.capture.skipIfClean
    queued.capture.skipEntryHashing ||= options.skipEntryHashing === true
    queued.capture.pendingSnapshotFileWork = runtime.pendingSnapshotFileWork
    return queued.completion
  }
  const capture = {
    skipIfClean: options.skipIfClean === true,
    allDomains: options.fullCheckpoint === true,
    skipEntryHashing: options.skipEntryHashing === true,
    pendingSnapshotFileWork: runtime.pendingSnapshotFileWork
  }
  const completion = enqueuePrimaryStateOperation(owner, async () => {
    // Once batching starts, later flushes need fresh captures even without generation changes.
    if (context.queuedSnapshot?.capture === capture) {
      context.queuedSnapshot = undefined
    }
    if (batchable) {
      await capture.pendingSnapshotFileWork
    }
    const { signal } = options
    if (signal?.aborted) {
      throw new Error('Persistence flush aborted')
    }
    if (
      capture.skipIfClean &&
      runtime.dirtyProfileStateDomains?.size === 0 &&
      !runtime.automationRunsChanges.hasPendingPatch() &&
      runtime.lastDurableWriteGeneration >= runtime.writeGeneration
    ) {
      return
    }
    // Earlier writes may clear dirty domains before this full checkpoint runs.
    if (capture.allDomains) {
      runtime.dirtyProfileStateDomains = null
    }
    await writeToDiskAsync(owner, {
      wholeSessions: options.fullCheckpoint === true,
      skipEntryHashing: capture.skipEntryHashing
    })
  })
  if (batchable) {
    context.queuedSnapshot = { completion, capture }
  }
  // Caller cancellation must not discard an admitted write or its acknowledgement/order.
  return waitForPromiseWithSignal(completion, options.signal)
}

export function enqueuePrimaryStateOperation<T>(
  owner: PrimaryStateWriteOperations,
  operation: () => Promise<T>
): Promise<T> {
  const context = owner[primaryStateWriteOperationsContext]
  const { runtime } = context
  // Independent operations separate adjacent snapshot and mutation batches.
  context.queuedSnapshot = undefined
  context.queuedMutationBatch = undefined
  const previousWrite = Promise.all([
    runtime.pendingWrite,
    runtime.pendingSnapshotFileWork ?? Promise.resolve()
  ]).then(() => {})
  const write = previousWrite.then(operation).finally(() => {
    if (context.queuedSnapshot?.completion === write) {
      context.queuedSnapshot = undefined
    }
  })
  const trackedWrite = write
    .then(() => {})
    .catch((err) => {
      console.error('[persistence] Failed to write state:', err)
    })
    .finally(() => {
      if (runtime.pendingWrite === trackedWrite) {
        runtime.pendingWrite = null
      }
    })
  runtime.pendingWrite = trackedWrite
  return write
}

/** wholeSessions re-serializes session entries instead of patching from the acknowledged baseline,
 *  catching in-place edits below entry depth; checkpoints and exports need it. */
export async function writeToDiskAsync(
  owner: PrimaryStateWriteOperations,
  options: WriteToDiskAsyncOptions = {}
): Promise<boolean> {
  const { wholeSessions = false, skipEntryHashing = false } = options
  const { runtime } = owner[primaryStateWriteOperationsContext]
  if (runtime.fatalMutationError) {
    throw runtime.fatalMutationError
  }
  if (runtime.writesFrozen) {
    return false
  }
  const gen = runtime.writeGeneration
  if (runtime.profileStateAuthority?.asynchronous) {
    return writeProfileStateInWorkerWithSealing(
      owner[primaryStateWriteOperationsContext],
      runtime.profileStateAuthority,
      wholeSessions,
      () => {
        void enqueueWrite(owner, { skipIfClean: true }).catch(() => {})
      },
      skipEntryHashing
    )
  }
  return writeToDiskSync(owner[primaryStateWriteOperationsContext], { expectedGeneration: gen })
}
