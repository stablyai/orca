import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import {
  canSpawnOnWorkerThread,
  isWorkerLossError,
  workerDisabled
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { launchProcessSpecOnWindowsWorker } from './process-spec-worker-launch'

/** Windows launches queue on one worker, and an antivirus scan can hold a single one for over 20 s. */
export const WORKER_START_ALLOWANCE_MS = 55_000

/** `sinceStartMs`: from the start of the process until main has its answer. */
type ReadOnlyProbeResult = ProcessResult & { sinceStartMs?: number }

/** For probes that only read, as a lost worker makes it ask again: CreateProcessW blocks its calling thread, so Windows starts them on the worker. POSIX already launches off main. */
export async function runReadOnlyProbe(
  probe: ProcessSpec & { timeoutMs: number },
  startAllowanceMs = WORKER_START_ALLOWANCE_MS
): Promise<ReadOnlyProbeResult> {
  if (process.platform !== 'win32' || workerDisabled() || !canSpawnOnWorkerThread()) {
    return runProcess(probe)
  }
  let startedAt = Infinity
  try {
    const result = await runProcess({
      ...probe,
      timeoutMs: startAllowanceMs + probe.timeoutMs,
      launch: (spec, outputCapture) => {
        const launched = launchProcessSpecOnWindowsWorker(
          spec,
          undefined,
          () => {},
          true,
          outputCapture,
          { runTimeoutMs: probe.timeoutMs, boundOutputAfterExit: true }
        )
        launched?.child.once('spawn', () => {
          startedAt = performance.now()
        })
        return launched
      }
    })
    return { ...result, sinceStartMs: performance.now() - startedAt }
  } catch (error) {
    if (!isWorkerLossError(error)) {
      throw error
    }
    // The worker was lost, not the program. The probe only reads, so it can run again here.
    return runProcess(probe)
  }
}
