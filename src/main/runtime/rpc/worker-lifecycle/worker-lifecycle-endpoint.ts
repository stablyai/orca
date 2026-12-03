import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { RpcDispatcher } from '../dispatcher'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import type { WorkerLifecycleNativeRequest } from '../../../pty/worker-lifecycle/native-worker-lifecycle-broker'
import {
  createWorkerLifecycleGrant,
  type WorkerLifecycleHostBinding
} from './worker-lifecycle-grant'
import { workerLifecycleResult } from './worker-lifecycle-result'

/** Install after native authentication and formal binding, before sending native activate. */
export function createWorkerLifecycleEndpoint(
  runtime: OrcaRuntimeService,
  binding: WorkerLifecycleHostBinding,
  native: { assertAuthenticated: () => void; assertActive: () => void }
) {
  const grant = createWorkerLifecycleGrant(runtime, binding, {
    assertNativeAuthenticated: native.assertAuthenticated,
    assertNativeActive: native.assertActive
  })
  const dispatch = (input: unknown, signal: AbortSignal) => {
    const prepared = grant.prepare(input)
    return new RpcDispatcher({
      runtime,
      methods: ORCHESTRATION_METHODS,
      callerScope: prepared.scope
    }).dispatch(prepared.request, { signal })
  }
  return {
    revoke: grant.revoke,
    async handle(input: WorkerLifecycleNativeRequest, signal: AbortSignal) {
      const waiting = input.operation === 'check' || input.operation === 'ask_resume'
      const cancelled = new AbortController()
      const operationSignal = waiting ? AbortSignal.any([signal, cancelled.signal]) : signal
      const monitor = waiting
        ? setInterval(() => {
            try {
              grant.assertActive(input.operation)
            } catch {
              cancelled.abort()
            }
          }, 500)
        : undefined
      const { type: _type, ...report } = input
      try {
        const response = await dispatch(report, operationSignal)
        if (
          input.operation !== 'receipt' &&
          !response.ok &&
          !['forbidden', 'consumer_fenced', 'dispatch_inactive', 'response_too_large'].includes(
            response.error.code
          )
        ) {
          try {
            const receipt = await dispatch(
              {
                id: input.id,
                operation: 'receipt',
                requestId: input.requestId
              },
              operationSignal
            )
            const recovered = workerLifecycleResult(
              'receipt',
              input.requestId,
              receipt,
              grant.operationForRequest(input.requestId)
            )
            if (
              recovered.state === 'completed' &&
              (recovered.settlement === 'accepted' ||
                recovered.settlement === 'rejected' ||
                recovered.ok === true)
            ) {
              const original = grant.operationForRequest(input.requestId)
              if (original && original !== 'worker_done' && original !== 'heartbeat') {
                grant.assertActive('receipt')
              }
              return recovered
            }
          } catch {
            // Ended custody or an unreadable receipt leaves the original operation unknown.
          }
        }
        // A completed transaction stays completed if cleanup ends native custody afterward.
        const original = grant.operationForRequest(input.requestId)
        if (original && original !== 'worker_done' && original !== 'heartbeat') {
          grant.assertActive(input.operation)
        }
        return workerLifecycleResult(input.operation, input.requestId, response, original)
      } catch (error) {
        return {
          ok: false,
          requestId: input.requestId,
          settlement: 'unknown',
          recovery: { operation: 'receipt', requestId: input.requestId },
          code: error instanceof OrchestrationError ? error.code : 'operation_unknown',
          reason:
            error instanceof OrchestrationError
              ? error.message.slice(0, 2048)
              : 'Inspect the original request receipt; do not send a new report identity.'
        }
      } finally {
        if (monitor) {
          clearInterval(monitor)
        }
      }
    }
  }
}
