import type { getLocalPtyProvider } from '../../ipc/pty/provider/registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcadFeatureReadiness } from '../../runtime/rpc/startup/orcad-readiness'
import { placeUnshownLiveTerminalsBestEffort } from '../../runtime/terminal/adoption/unshown-live-terminal-placement'
import type { createOrcadStartupTiming } from '../diagnostics/orcad-startup-timing'

/** Restored orchestration authority, the legacy terminal reconcile and unshown placement, in order. */
export async function restoreOrcadTerminalAuthority(
  runtime: OrcaRuntimeService,
  timed: ReturnType<typeof createOrcadStartupTiming>['time'],
  readiness: OrcadFeatureReadiness,
  localProvider: typeof getLocalPtyProvider
): Promise<void> {
  await timed('orchestration', () => runtime.refreshRestoredOrchestrationAuthority())
  readiness.open('orchestration')
  // Terminal inventory stays on the critical path: no latch, every client needs it at connect.
  await timed('reconcile-terminals', () => runtime.reconcileLegacyWorkerTerminals())
  // Off the critical path: it waits for chat continuations and reports what they left.
  void runtime.reportWorkerStopsAcrossRestartOnce()

  await placeUnshownLiveTerminalsBestEffort(runtime)

  readiness.open('unshownPlacement')
  runtime.agentTransitions.seedRestoredRows()
  void runtime.sidebarFacts?.reconcileSortStampTiers(localProvider())
}
