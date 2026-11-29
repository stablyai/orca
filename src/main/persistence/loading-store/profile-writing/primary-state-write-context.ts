import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'
import type { QueuedDurableMutation } from './durable-mutation-batches'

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
  /** Durable mutations not yet started; ones arriving now join this batch. */
  queuedMutations?: QueuedDurableMutation[]
}
