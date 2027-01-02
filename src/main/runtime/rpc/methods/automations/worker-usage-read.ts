import type { RpcContext } from '../../core'
import { recordSettledWorkerUsage } from '../../../orchestration/workers/usage/worker-usage-recorder'
import { federatedWorkerUsageReader } from '../../../orchestration/workers/usage/federated-worker-usage'
import type { WorkerDispatchUsage } from '../../../orchestration/workers/usage/worker-dispatch-usage-summary'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'

/** Records what settled since the last pass, then reads every recorded worker Dispatch. `pending`
 *  asks the client back: the pass ran long, failed, or left Dispatches waiting. */
export async function recordAndReadWorkerUsage(
  runtime: RpcContext['runtime']
): Promise<{ recorded: WorkerDispatchUsage[]; pending: boolean }> {
  const orchestration = runtime.parts.orchestration
  const db = orchestration.getOrchestrationDb()
  const pass = recordSettledWorkerUsage(
    db,
    orchestration.agentUsageClients(),
    Date.now(),
    federatedWorkerUsageReader(orchestration)
  ).catch(() => true)
  // Answer with what is recorded if collecting runs long.
  const pending = await Promise.race([
    pass,
    new Promise<true>((resolve) => setTimeout(() => resolve(true), 2_000).unref?.())
  ])
  // A failed read must not hide the automations' numbers.
  const recorded = await orchestrationReader()
    .read(db, 'workerDispatchUsage', { now: Date.now() })
    .catch(() => null)
  return { recorded: recorded ?? [], pending: pending || recorded === null }
}
