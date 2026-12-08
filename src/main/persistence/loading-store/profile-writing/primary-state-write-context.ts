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
  keepOnWriteFailure: boolean
  reject: (error: unknown) => void
}

export type QueuedDurableMutationBatch = {
  entries: QueuedDurableMutationEntry[]
  keepOnWriteFailure: boolean
  isolated: boolean
  pendingSnapshotFileWork: Promise<void> | null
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
}
