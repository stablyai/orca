import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { ORCHESTRATION_LAUNCH_SPEED_RUNTIME_CAPABILITY } from '../../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

export type WorkerSpeed = 'standard' | 'fast'
export type WorkerPreferences = AgentLaunchPreferences & {
  serviceTier?: 'default' | 'fast'
  fastMode?: boolean
}

export function workerSpeedOptions(
  agent: TuiAgent,
  speed?: WorkerSpeed
): WorkerPreferences | undefined {
  if (!speed) {
    return undefined
  }
  if (agent === 'codex') {
    return { serviceTier: speed === 'fast' ? 'fast' : 'default' }
  }
  if (agent === 'claude') {
    return { fastMode: speed === 'fast' }
  }
  throw new OrchestrationError('invalid_argument', '--speed requires a Codex or Claude worker.')
}

export function assertWorkerSpeedSupported(server: string, capabilities?: readonly string[]) {
  if (!capabilities?.includes(ORCHESTRATION_LAUNCH_SPEED_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${server} does not support --speed.`,
      { effectsApplied: false }
    )
  }
}

export function workerStartupOptions(preferences?: WorkerPreferences) {
  if (!preferences) {
    return {}
  }
  return preferences.serviceTier || preferences.fastMode !== undefined
    ? { startupSessionOptions: preferences }
    : { startupLaunchPreferences: preferences }
}
