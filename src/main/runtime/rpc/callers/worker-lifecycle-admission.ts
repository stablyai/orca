import type { RpcRequest } from '../core'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { hashCanonical } from '../orchestration/mutations/orchestration-mutation-receipt'
import {
  isWorkerLifecycleMethod,
  type WorkerLifecycleAdmission
} from './worker-lifecycle-admission-contract'
export {
  isWorkerLifecycleMethod,
  type WorkerLifecycleAdmission
} from './worker-lifecycle-admission-contract'

export function createWorkerLifecycleAdmission({
  request,
  fingerprint,
  requireExisting,
  receiptAttempted,
  assertActive,
  validateResponse
}: {
  request: RpcRequest
  fingerprint: string
  requireExisting: boolean | (() => boolean)
  receiptAttempted?: () => void
  assertActive: () => void
  validateResponse?: (response: unknown) => void
}): WorkerLifecycleAdmission {
  if (
    !fingerprint.startsWith('worker-lifecycle:') ||
    request.authToken !== '' ||
    !isWorkerLifecycleMethod(request.method)
  ) {
    throw new OrchestrationError('forbidden', 'Invalid worker lifecycle admission.')
  }
  const expected = hashCanonical(request)
  let admitted = false
  return Object.freeze({
    fingerprint,
    get requireExisting() {
      return typeof requireExisting === 'function' ? requireExisting() : requireExisting
    },
    receiptAttempted,
    assertActive,
    validateResponse,
    admit(candidate: unknown) {
      if (admitted || hashCanonical(candidate) !== expected) {
        throw new OrchestrationError(
          'forbidden',
          'Worker lifecycle admission does not match this request.'
        )
      }
      admitted = true
      assertActive()
    }
  })
}
