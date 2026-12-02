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
  assertActive,
  validateResponse
}: {
  request: RpcRequest
  fingerprint: string
  requireExisting: boolean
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
    requireExisting,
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
