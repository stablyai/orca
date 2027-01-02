import { SETUP_WAIT_GATE_MAX_MS } from '#shared/agent-launch/startup/setup-wait-output-gate'
import type { AwaitingWorkerStart } from './worker-start-background-readiness'
import type { StructuredWorkerSetupGate } from './worker-start-structured-setup-gate'

/** Waits on a structured worker's Setup for up to `timeoutMs`. */
export type StructuredSetupWait = (
  signal: AbortSignal,
  timeoutMs: number
) => Promise<StructuredWorkerSetupGate>

/** Waits on Setup for as long as a terminal worker's wrapper does, then settles the start from
 *  its verdict. */
export async function watchStructuredSetup(
  start: AwaitingWorkerStart,
  waitForSetup: StructuredSetupWait,
  signal: AbortSignal,
  clock: { dispose: () => void },
  awaiting: () => boolean
): Promise<void> {
  try {
    // Not less the time since launch, which a sleep can stretch past the whole wait.
    const verdict = await waitForSetup(signal, SETUP_WAIT_GATE_MAX_MS)
    if (!awaiting()) {
      return
    }
    start.db.workerStages.recordWorkerStage({
      dispatchId: start.dispatchId,
      stage: 'agent_readiness'
    })
    await start.handOver(verdict)
  } catch (error) {
    if (awaiting()) {
      await start.fail(error, 'setup_wait')
    }
  } finally {
    clock.dispose()
  }
}
