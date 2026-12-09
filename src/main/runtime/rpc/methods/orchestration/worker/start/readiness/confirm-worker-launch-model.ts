import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { recordWorkerLaunchObservation } from '../../../../../../orchestration/workers/launch/worker-launch-observation'
import { structuredWorkerLaunchReceipt } from '../launch/worker-launch-preferences'
import type { WorkerAgentPlacement } from '../placement/worker-start-agent-placement'

export async function confirmWorkerLaunchModel(
  db: OrchestrationDb,
  dispatchId: string,
  placement: Pick<WorkerAgentPlacement, 'structuredSession' | 'launch'>,
  deadline: number
): Promise<void> {
  const { structuredSession, launch } = placement
  const { agent, model } = launch.requested
  if (!structuredSession || agent !== 'opencode2' || !model) {
    return
  }
  const budgetMs = deadline - Date.now()
  const message = `OpenCode 2 did not confirm model ${model}. The task was not sent.`
  if (budgetMs <= 0) {
    throw new Error(message)
  }
  const options = await structuredSession.host.mutations
    .confirmLaunchModel(structuredSession.identity.sessionId, model, AbortSignal.timeout(budgetMs))
    .catch((error: unknown) => {
      throw new Error(`${message} ${error instanceof Error ? error.message : String(error)}`)
    })
  if (options?.model !== model) {
    throw new Error(message)
  }
  placement.launch = structuredWorkerLaunchReceipt(launch, { model: options.model })
  recordWorkerLaunchObservation(db, dispatchId, placement.launch)
}
