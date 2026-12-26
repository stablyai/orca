import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { fileWriteStep } from '../../filesystem/file-write-error'
import { track } from '../../telemetry/client'

export function recordManagedHookInstallFailure(agent: HookInstallAgent, error: unknown): void {
  try {
    track('agent_hook_install_failed', {
      agent,
      error_message: errnoCodeOrUnknown(error),
      step: fileWriteStep(error) ?? 'unknown'
    })
  } catch (telemetryError) {
    console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
  }
}
