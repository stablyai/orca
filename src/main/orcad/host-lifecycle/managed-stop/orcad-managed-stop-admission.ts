import type { OrcadManagedStopRequest } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { persistOrcadDaemonRetirementRecord } from './orcad-completed-stop-receipt'
import type { OrcadDaemonRetirement } from '../../daemon/orcad-daemon-retirement'
import { stopOrcadAutomationScheduler } from '../../host-runtime/orcad-automations'
import { holdOrcadTerminalAdmissionUntilExit } from './orcad-stop-terminal-admission'
import { markHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

// Keep daemon imports lazy so entry loading cannot initialize native code.
/** A stop that retires the daemon (decommission, rollback) ends the host's chats first. */
async function endChatsLazily(): Promise<void> {
  const { endStructuredAgentSessionHostChats } =
    await import('../../../runtime/agent-session/lifecycle/structured-agent-session-host-chat-ending')
  await endStructuredAgentSessionHostChats()
}

async function retireLazily(): Promise<OrcadDaemonRetirement> {
  const { retireOrcadDaemonIfIdle } = await import('../../daemon/orcad-daemon-retirement')
  return retireOrcadDaemonIfIdle()
}

/** Record managed-stop outcomes without vetoing the stop. */
export async function prepareOrcadManagedStop(
  request: OrcadManagedStopRequest,
  retire: () => Promise<OrcadDaemonRetirement> = retireLazily,
  stopAutomations: () => void = stopOrcadAutomationScheduler,
  holdTerminalAdmission: () => void = holdOrcadTerminalAdmissionUntilExit,
  endChats: () => Promise<void> = endChatsLazily
): Promise<void> {
  // Shutting down from here, before the drain, so nothing gated on it starts during retirement.
  markHostShuttingDown()
  // Fence spawns before potentially slow daemon retirement.
  holdTerminalAdmission()
  // Stop dispatch before census so new runs cannot race shutdown.
  stopAutomations()
  if (!request.retireIdleDaemon) {
    return
  }
  // An update keeps chats in the daemon; a stop that retires it keeps none. A host whose census
  // already counted them never gets here with any; this ends those it couldn't count (uninstall).
  await endChats().catch((error: unknown) => {
    console.error('[orcad] could not end chats before retiring the daemon:', error)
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
