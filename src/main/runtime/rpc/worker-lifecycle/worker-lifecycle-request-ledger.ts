import { OrchestrationError } from '../../orchestration/orchestration-error'
import { hashCanonical } from '../orchestration/mutations/orchestration-mutation-receipt'
import type { WorkerLifecycleInput, WorkerLifecycleOperation } from './worker-lifecycle-input'

const MAX_SEEN = 256

export function createWorkerLifecycleRequestLedger(now: () => number) {
  const seen = new Map<
    string,
    { digest: string; operation: WorkerLifecycleOperation; attempted: boolean }
  >()
  let lastHeartbeat: number | undefined
  const assertHeartbeat = () => {
    if (lastHeartbeat !== undefined && now() - lastHeartbeat < 30_000) {
      throw new OrchestrationError(
        'rate_limited',
        'Wait at least 30 seconds between new heartbeats.'
      )
    }
  }
  return {
    operation(requestId: string) {
      return seen.get(requestId)?.operation
    },
    prepare(value: Exclude<WorkerLifecycleInput, { operation: 'receipt' }>) {
      const { id: _id, ...payload } = value
      const digest = hashCanonical(payload)
      const previous = seen.get(value.requestId)
      if (previous && previous.digest !== digest) {
        throw new OrchestrationError(
          'request_mismatch',
          'Worker request ID already names different input.'
        )
      }
      if (!previous && seen.size >= MAX_SEEN - (value.operation === 'worker_done' ? 0 : 1)) {
        throw new OrchestrationError(
          'request_capacity_exhausted',
          'Worker lifecycle request capacity is exhausted; the final slot is reserved for worker_done.'
        )
      }
      if (!previous && value.operation === 'heartbeat') {
        assertHeartbeat()
      }
      const entry = previous ?? { digest, operation: value.operation, attempted: false }
      seen.set(value.requestId, entry)
      return {
        requireExisting: () => {
          if (!entry.attempted && value.operation === 'heartbeat') {
            assertHeartbeat()
          }
          return entry.attempted
        },
        receiptAttempted: () => {
          if (!entry.attempted) {
            entry.attempted = true
            if (value.operation === 'heartbeat') {
              lastHeartbeat = now()
            }
          }
        }
      }
    }
  }
}
