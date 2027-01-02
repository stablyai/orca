import type { getLocalPtyProvider } from '../../providers/pty/registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcadFeatureReadiness } from '../../runtime/rpc/startup/orcad-readiness'
import { placeUnshownLiveTerminalsBestEffort } from '../../runtime/terminal/adoption/unshown-live-terminal-placement'
import type { createOrcadStartupTiming } from '../diagnostics/orcad-startup-timing'

/** Restored orchestration authority, the legacy terminal reconcile and unshown placement, in order. */
export async function restoreOrcadTerminalAuthority(
  runtime: OrcaRuntimeService,
  timed: ReturnType<typeof createOrcadStartupTiming>['time'],
  readiness: OrcadFeatureReadiness,
  localProvider: typeof getLocalPtyProvider,
  windowRestoresTerminals = false,
  startDesktopSweep?: () => void
): Promise<void> {
  if (windowRestoresTerminals) {
    runtime.parts.orchestration.startupWorkerAuthority.begin()
    readiness.open('orchestration')
  } else {
    await timed('orchestration', () =>
      runtime.parts.recovery.refreshRestoredOrchestrationAuthority()
    )
    readiness.open('orchestration')
    // Terminal inventory stays on the critical path: no latch, every client needs it at connect.
    await timed('reconcile-terminals', () =>
      runtime.parts.recovery.reconcileLegacyWorkerTerminals()
    )
    // Off the critical path: it waits for chat continuations and reports what they left.
    void runtime.parts.recovery.reportWorkerStopsAcrossRestartOnce()

    await placeUnshownLiveTerminalsBestEffort(runtime.parts.queries)
  }
  readiness.open('unshownPlacement')
  if (startDesktopSweep) {
    startDesktopSweep()
    return
  }
  runtime.parts.agents.agentTransitions.seedRestoredRows()
  void runtime.parts.sidebar.sidebarFacts?.reconcileSortStampTiers(localProvider())
}
