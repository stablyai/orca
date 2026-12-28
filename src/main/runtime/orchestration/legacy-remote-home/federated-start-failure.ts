import { remoteStartRefusedWithoutEffects } from './federated-worker-start-receipts'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'

export const UNSTARTED_FEDERATED_STAGE = 'remote_attach_refused'

export function remoteFederatedFailureStage(stage: string | undefined): string {
  return stage === UNSTARTED_FEDERATED_STAGE ? 'remote_attach' : (stage ?? 'remote_attach')
}

export async function failFederatedStart(
  db: OrchestrationDb,
  dispatchId: string,
  error: unknown,
  sent: boolean,
  cleanup?: () => Promise<void>
) {
  const reason = errorMessage(error)
  const neverStarted = !sent || remoteStartRefusedWithoutEffects(error)
  const worker = db.workerDispatches.failWorkerStart(
    dispatchId,
    neverStarted ? UNSTARTED_FEDERATED_STAGE : 'remote_attach',
    reason
  )
  if (neverStarted) {
    await cleanup?.().catch((error: unknown) => {
      console.warn('[bots] refused federated start budget cleanup will retry', error)
    })
  }
  return worker
}

export async function reconcileUnstartedFederatedBudget(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  botId: string,
  dispatchId: string
): Promise<boolean> {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (worker?.state !== 'failed' || worker.stage !== UNSTARTED_FEDERATED_STAGE) {
    return false
  }
  const now = Date.parse(worker.updated_at)
  if (!Number.isFinite(now)) {
    return false
  }
  const store = await runtime.openAgentSessionRecordStore()
  await store.botBudgets.markUnavailable({
    botId,
    sourceId: `dispatch:${dispatchId}`,
    now,
    active: false,
    neverStarted: true
  })
  return true
}
