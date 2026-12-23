import { workerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  workerStartOptions,
  workerStartOptionsAgentValue
} from '../launch/worker-launch-observation'
import type { DispatchContextRow, MessageType } from '../../db/orchestration-records'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { workerReportUsage } from './worker-usage'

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

export function workerReportFacts(
  db: OrchestrationDb,
  runtime: Pick<OrcaRuntimeService, 'getUsageRateLimits'>,
  type: MessageType,
  dispatch: DispatchContextRow | undefined,
  to: string
) {
  if (type !== 'worker_done' || !dispatch) {
    return {}
  }
  const json = db.getWorkerDispatch(dispatch.id)?.start_options
  const options = json ? workerStartOptions(json) : undefined
  const agent = workerStartOptionsAgentValue(options)
  const settings = workerSettings(options)
  return {
    workerSettings: isTuiAgent(agent) ? { agent, ...settings } : settings,
    workerUsage: workerReportUsage(db, dispatch, to, () => runtime.getUsageRateLimits?.())
  }
}
