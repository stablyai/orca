import { workerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { workerStartOptions } from '../launch/worker-launch-observation'
import type { MessageType } from '../../db/orchestration-records'

export function bindCoordinatorMutationPayload(
  type: MessageType,
  payload: string | null | undefined,
  dispatchId: string
): string | undefined {
  if (type !== 'escalation' && type !== 'decision_gate') {
    return payload ?? undefined
  }
  if (!payload) {
    return JSON.stringify({ dispatchId })
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return payload
    }
    return JSON.stringify({ ...parsed, dispatchId })
  } catch {
    return payload
  }
}

export function workerReportSettings(
  db: OrchestrationDb,
  type: MessageType,
  senderDispatchId: string | undefined
) {
  if (type !== 'worker_done' || !senderDispatchId) {
    return undefined
  }
  const json = db.workerDispatches.getWorkerDispatch(senderDispatchId)?.start_options
  return json ? workerSettings(workerStartOptions(json)) : undefined
}
