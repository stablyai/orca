import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { track } from '../../telemetry/client'
import { classifyHookInstallError, setRefusedHookSaveRetriedSink } from './refused-hook-save-retry'

setRefusedHookSaveRetriedSink((agent, step, outcome, tries) => {
  try {
    track('agent_hook_save_retried', { agent, step, outcome, tries })
  } catch (telemetryError) {
    console.error('[agent-hooks] Failed to record hook-save-retry telemetry:', telemetryError)
  }
})

export function recordManagedHookInstallFailure(agent: HookInstallAgent, error: unknown): void {
  try {
    const { code, target, step } = classifyHookInstallError(error)
    track('agent_hook_install_failed', { agent, error_message: code, target, step })
  } catch (telemetryError) {
    console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
  }
}
