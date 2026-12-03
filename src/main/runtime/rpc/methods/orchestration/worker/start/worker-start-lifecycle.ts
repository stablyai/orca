import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { createWorkerLifecyclePendingLaunch } from '../../../../../../pty/worker-lifecycle/worker-lifecycle-pending-launch'
import { requireWorkerAuthority } from './placement/worker-placement-topology'
import { placeWorkerAgent } from './placement/worker-start-agent-placement'
import { failWorkerStartWithReceipt } from './worker-start-receipt'

export function createWorkerStartLifecycle(
  runtime: OrcaRuntimeService,
  runId: string,
  started: { task: { id: string }; dispatch: { id: string } }
) {
  const pending = createWorkerLifecyclePendingLaunch()
  return {
    place(input: Parameters<typeof placeWorkerAgent>[0]) {
      return pending.run(() => placeWorkerAgent(input))
    },
    fail(input: Parameters<typeof failWorkerStartWithReceipt>[0]) {
      pending.close()
      return failWorkerStartWithReceipt(input)
    },
    activate(terminalHandle: string, deadlineAt: number) {
      return pending.activate(
        runtime,
        () => ({
          runId,
          taskId: started.task.id,
          dispatchId: started.dispatch.id,
          terminalHandle,
          ...requireWorkerAuthority(runtime, terminalHandle),
          runtimeEpoch: runtime.getRuntimeId()
        }),
        deadlineAt
      )
    }
  }
}
