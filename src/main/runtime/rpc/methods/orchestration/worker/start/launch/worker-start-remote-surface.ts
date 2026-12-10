import type { AgentLaunchSurface } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-surface'
import { ORCHESTRATION_WORKER_START_SURFACE_RUNTIME_CAPABILITY } from '../../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

/** `--on` to a server that runs its own workers: the server applies `--surface`, but one without
 *  the surface capability strips it and follows its own setting, so the start is refused first. */
export async function refuseSurfaceTheServerDrops(
  params: { surface?: AgentLaunchSurface },
  serverName: string,
  serverSupports: (capability: string) => Promise<boolean>
): Promise<void> {
  if (
    params.surface &&
    !(await serverSupports(ORCHESTRATION_WORKER_START_SURFACE_RUNTIME_CAPABILITY))
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${serverName} cannot start a worker as a chat or a terminal on request. Update Orca there, or omit --surface. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** `--on` to an older server: its remote attachment always starts a terminal, so a chat pick would be lost. */
export function refuseChatOnRemoteAttachment(
  params: { surface?: AgentLaunchSurface },
  serverName: string
): void {
  if (params.surface === 'chat') {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${serverName} starts --on workers in a terminal, so --surface chat can't be honoured. Update Orca there, or omit --surface. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
