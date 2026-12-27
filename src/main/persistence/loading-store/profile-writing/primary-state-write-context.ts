import type { StoreRuntimeState } from '../store-runtime-state'
import type { ProfileWriteQueue } from './profile-write-queue'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'

export type PrimaryStateWriteOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'admission'
  | 'automationRunsChanges'
  | 'changes'
  | 'githubCache'
  | 'heldLayouts'
  | 'listeners'
  | 'pendingWork'
  | 'profileStateAuthority'
  | 'protectedSecrets'
  | 'replaceRetiredAuthority'
  | 'saveTimer'
  | 'workerPermissions'
  | 'state'
>

export type PrimaryStateWriteOperationsContext = {
  readonly runtime: PrimaryStateWriteOperationsRuntime
  readonly serialization: StateSerializationSecretHandlingOperations
  readonly queue: ProfileWriteQueue
}
