import type { TopoRuntimeService } from '../../runtime/topo-runtime'
import type { TopodFeatureReadiness } from '../../runtime/rpc/startup/topod-readiness'
import { placeUnshownLiveTerminalsBestEffort } from '../../runtime/terminal/adoption/unshown-live-terminal-placement'
import type { createTopodStartupTiming } from '../diagnostics/topod-startup-timing'

/** Restored orchestration authority, the legacy terminal reconcile and unshown placement, in order. */
export async function restoreTopodTerminalAuthority(
  runtime: TopoRuntimeService,
  timed: ReturnType<typeof createTopodStartupTiming>['time'],
  readiness: TopodFeatureReadiness
): Promise<void> {
  await timed('orchestration', () => runtime.refreshRestoredOrchestrationAuthority())
  readiness.open('orchestration')
  // Terminal inventory stays on the critical path: no latch, every client needs it at connect.
  await timed('reconcile-terminals', () => runtime.reconcileLegacyWorkerTerminals())
  // Off the critical path: it waits for chat continuations and reports what they left.
  void runtime.reportWorkerStopsAcrossRestartOnce()

  await placeUnshownLiveTerminalsBestEffort(runtime)

  readiness.open('unshownPlacement')
}
