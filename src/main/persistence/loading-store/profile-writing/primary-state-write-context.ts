import type { DurableProfileStateMutation } from '../store-runtime-state'
import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'

export type AdmittedDurableMutation = {
  persist: DurableProfileStateMutation<unknown>['persist']
  rollback?: () => void
  resolve: () => void
}

export type QueuedDurableMutationEntry = {
  admit: (
    run: <T>(mutate: () => DurableProfileStateMutation<T>) => DurableProfileStateMutation<T>
  ) => AdmittedDurableMutation
  reject: (error: unknown) => void
}

export type QueuedDurableMutationBatch = {
  entries: QueuedDurableMutationEntry[]
  keepOnWriteFailure: boolean
  pendingSnapshotFileWork: Promise<void> | null
}

export type EnqueueWriteOptions = {
  fullCheckpoint?: boolean
  skipIfClean?: boolean
  signal?: AbortSignal
}

export type WriteToDiskAsyncOptions = {
  wholeSessions?: boolean
}

export type PrimaryStateWriteOperationsContext = {
  runtime: PrimaryStateWriteOperationsRuntime
  serialization: StateSerializationSecretHandlingOperations
  queuedSnapshot?: {
    completion: Promise<void>
    capture: {
      skipIfClean: boolean
      /** Save every domain, not just tracked ones. */
      allDomains: boolean
      pendingSnapshotFileWork: Promise<void> | null
    }
  }
  queuedMutationBatch?: QueuedDurableMutationBatch
  /** FIFO memory-admission tail serializing save-first and write-behind mutations without blocking on background snapshot flushes. */
  admissionTail?: Promise<void>
  /** Current exponential backoff delay after consecutive failed scheduled writes; reset to 0 on success. */
  writeRetryDelayMs?: number
}
