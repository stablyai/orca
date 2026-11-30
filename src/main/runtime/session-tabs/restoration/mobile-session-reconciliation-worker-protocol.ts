import type {
  MobileSessionReconciliationBatchInput,
  MobileSessionReconciliationBatchResult
} from './mobile-session-reconciliation-core'

export type MobileSessionReconciliationWorkerRequest = {
  id: number
  input: MobileSessionReconciliationBatchInput
}

export type MobileSessionReconciliationWorkerResponse =
  | { id: number; ok: true; result: MobileSessionReconciliationBatchResult }
  | { id: number; ok: false; error: string }
