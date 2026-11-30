import type {
  MobileSessionReconciliationBatchInput,
  MobileSessionReconciliationBatchResult
} from './mobile-session-reconciliation-batch'

export type MobileSessionReconciliationWorkerRequest = {
  id: number
  batch: MobileSessionReconciliationBatchInput
}

export type MobileSessionReconciliationWorkerResponse =
  | { id: number; ok: true; result: MobileSessionReconciliationBatchResult }
  | { id: number; ok: false; error: string }
