import {
  ORCHESTRATION_LAUNCH_SPEED_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { resolveFederatedWorkerLaunchPreferences } from './launch/worker-launch-preferences'
import type { WorkerStartInput } from './worker-start-input'

export async function prepareRemoteOwnedRetryLaunch(
  params: WorkerStartInput,
  serverName: string,
  supportsLaunchPreferences: (capability: string) => Promise<boolean>
): Promise<{ params: WorkerStartInput; warning?: string }> {
  if (!params.model && !params.effort && !params.speed) {
    return { params }
  }
  const capabilities: string[] = []
  for (const capability of [
    ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
    ...(params.speed ? [ORCHESTRATION_LAUNCH_SPEED_RUNTIME_CAPABILITY] : [])
  ]) {
    if (await supportsLaunchPreferences(capability)) {
      capabilities.push(capability)
    }
  }
  const createsWorktree = params.worktree === 'new-top-level' || params.worktree === 'new-child'
  try {
    const plan = resolveFederatedWorkerLaunchPreferences({
      params,
      createsWorktree,
      capabilities,
      serverName
    })
    return {
      params: { ...params, model: plan.model, effort: plan.effort },
      ...(plan.warning ? { warning: plan.warning } : {})
    }
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw new OrchestrationError(error.code, error.message, { effectsApplied: false })
    }
    throw error
  }
}
