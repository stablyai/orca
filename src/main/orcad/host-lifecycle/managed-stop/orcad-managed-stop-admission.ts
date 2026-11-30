import type { OrcadManagedStopRequest } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { persistOrcadDaemonRetirementRecord } from './orcad-completed-stop-receipt'
import type { OrcadDaemonRetirement } from '../../daemon/orcad-daemon-retirement'
import { stopOrcadAutomationScheduler } from '../../host-runtime/orcad-automations'
import { holdOrcadTerminalAdmissionUntilExit } from './orcad-stop-terminal-admission'

// Keep daemon imports lazy so entry loading cannot initialize native code.
async function retireLazily(): Promise<OrcadDaemonRetirement> {
  const { retireOrcadDaemonIfIdle } = await import('../../daemon/orcad-daemon-retirement')
  return retireOrcadDaemonIfIdle()
}

/** A stop that retires the daemon ends the host's chats first, so their daemon can retire. */
async function endChatsLazily(): Promise<void> {
  const { endOrcadKeptChats } = await import('../../daemon/orcad-kept-chat-ending')
  await endOrcadKeptChats()
}

/** Record managed-stop outcomes without vetoing the stop. */
export async function prepareOrcadManagedStop(
  request: OrcadManagedStopRequest,
  retire: () => Promise<OrcadDaemonRetirement> = retireLazily,
  stopAutomations: () => void = stopOrcadAutomationScheduler,
  holdTerminalAdmission: () => void = holdOrcadTerminalAdmissionUntilExit,
  endChats: () => Promise<void> = endChatsLazily
): Promise<void> {
  // Fence spawns before potentially slow daemon retirement.
  holdTerminalAdmission()
  // Stop dispatch before census so new runs cannot race shutdown.
  stopAutomations()
  if (!request.retireIdleDaemon) {
    return
  }
  await endChats().catch((error: unknown) => {
    console.error('[orcad] could not end chats before daemon retirement:', error)
  })
  const outcome = await retire().catch((error: unknown): OrcadDaemonRetirement => ({
    retirement: 'unverifiable',
    liveSessions: null,
    reason: `Retirement failed: ${error instanceof Error ? error.message : String(error)}`
  }))
  try {
    persistOrcadDaemonRetirementRecord(request, outcome)
  } catch (error) {
    // Missing retirement records remain unverifiable to the completion reader.
    console.error('[orcad] could not record daemon retirement:', error)
  }
}
