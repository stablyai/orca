import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { AgentLaunchPreferences } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { OrchestrationWorkerLaunchReceipt } from './start/launch/worker-launch-preferences'
import type { PipelineDispatchClaim } from '../../../../orchestration/db/runs/pipeline-run-authority'

export type SystemWorkerCoordinator = {
  workspaceId: string
  keepWorkerTabOpen?: boolean
  requiredMode?: 'structured' | 'terminal'
  launchPreferences?: AgentLaunchPreferences
  launchReceipt?: OrchestrationWorkerLaunchReceipt
  pipelineAuthority?: PipelineDispatchClaim
  decorateTask?: (task: string, cliCommand: string) => string
  prepared: (
    worker: { dispatchId: string; sessionId: string },
    authority: { paneKey: string | null }
  ) => void | Promise<void>
}

export function applySystemWorkerLaunch(
  coordinator: SystemWorkerCoordinator | undefined,
  launch: {
    preferences: AgentLaunchPreferences | undefined
    receipt: OrchestrationWorkerLaunchReceipt
  }
): void {
  if (coordinator?.launchReceipt) {
    launch.receipt = coordinator.launchReceipt
  }
  if (coordinator?.launchPreferences) {
    launch.preferences = coordinator.launchPreferences
  }
}

export function systemWorkerStartIsReady(result: unknown): boolean {
  return Boolean(
    result && typeof result === 'object' && 'state' in result && result.state === 'ready'
  )
}

export function assertSystemWorkerMode(
  coordinator: SystemWorkerCoordinator | undefined,
  mode: 'structured' | 'terminal'
): void {
  if (coordinator?.requiredMode && mode !== coordinator.requiredMode) {
    throw new Error('pipeline_surface_unavailable')
  }
}

export async function bindSystemWorkerCoordinator(
  coordinator: SystemWorkerCoordinator | undefined,
  db: OrchestrationDb,
  paneKey: string | null,
  dispatchId: string,
  sessionId: string
): Promise<void> {
  if (!coordinator) {
    return
  }
  if (paneKey && coordinator.keepWorkerTabOpen !== false) {
    db.keepWorkerTerminalOpen(paneKey)
  }
  await coordinator.prepared({ dispatchId, sessionId }, { paneKey })
}
