import type { OrcadManagedStopRequest } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { errorMessage } from '../../../../shared/errors/error-message'
import { persistOrcadDaemonRetirementRecord } from './orcad-completed-stop-receipt'
import type { OrcadDaemonRetirement } from '../../daemon/orcad-daemon-retirement'
import { stopOrcadAutomationScheduler } from '../../host-runtime/orcad-automations'
import { holdOrcadTerminalAdmissionUntilExit } from './orcad-stop-terminal-admission'
import { markHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

// Keep daemon imports lazy so entry loading cannot initialize native code.
async function retireLazily(signal?: AbortSignal): Promise<OrcadDaemonRetirement> {
  const { retireOrcadDaemonIfIdle } = await import('../../daemon/orcad-daemon-retirement')
  return retireOrcadDaemonIfIdle(signal ? { signal } : {})
}

/** Record managed-stop outcomes without vetoing the stop. */
export async function prepareOrcadManagedStop(
  request: OrcadManagedStopRequest,
  retire: (signal?: AbortSignal) => Promise<OrcadDaemonRetirement> = retireLazily,
  stopAutomations: () => void = stopOrcadAutomationScheduler,
  holdTerminalAdmission: () => void = holdOrcadTerminalAdmissionUntilExit,
  signal?: AbortSignal
): Promise<void> {
  // Shutting down from here, before the drain, so nothing gated on it starts during retirement.
  markHostShuttingDown()
  // Fence spawns before potentially slow daemon retirement.
  holdTerminalAdmission()
  // Stop dispatch before census so new runs cannot race shutdown.
  stopAutomations()
  if (!request.retireIdleDaemon || signal?.aborted) {
    return
  }
  const outcome = await retire(signal).catch((error: unknown): OrcadDaemonRetirement => ({
    retirement: 'unverifiable',
    liveSessions: null,
    reason: `Retirement failed: ${errorMessage(error)}`
  }))
  // Late completion after the bounded prepare budget elapsed must not write stale receipts.
  if (signal?.aborted) {
    return
  }
  try {
    persistOrcadDaemonRetirementRecord(request, outcome)
  } catch (error) {
    // Missing retirement records remain unverifiable to the completion reader.
    console.error('[orcad] could not record daemon retirement:', error)
  }
}
