import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import {
  canSpawnOnWorkerThread,
  isWorkerLossError,
  workerDisabled
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { launchProcessSpecOnWindowsWorker } from './process-spec-worker-launch'

/** Windows launches queue on one worker, and an antivirus scan can hold a single one for over 20 s. */
const WORKER_START_ALLOWANCE_MS = 55_000

/** For probes that only read: CreateProcessW blocks its calling thread, so Windows starts them on the worker. POSIX already launches off main. */
export async function runReadOnlyProbe(
  probe: ProcessSpec & { timeoutMs: number }
): Promise<ProcessResult> {
  if (process.platform !== 'win32' || workerDisabled() || !canSpawnOnWorkerThread()) {
    return runProcess(probe)
  }
  try {
    const result = await runProcess({
      ...probe,
      timeoutMs: WORKER_START_ALLOWANCE_MS + probe.timeoutMs,
      launch: (spec, outputCapture) =>
        launchProcessSpecOnWindowsWorker(spec, undefined, () => {}, true, outputCapture, {
          runTimeoutMs: probe.timeoutMs,
          boundOutputAfterExit: true
        })
    })
    // The worker applies the limit, so here it only shows as a kill the caller didn't ask for.
    return result.signal && !probe.signal?.aborted ? { ...result, timedOut: true } : result
  } catch (error) {
    if (!isWorkerLossError(error)) {
      throw error
    }
    // The worker was lost, not the program. The probe only reads, so it can run again here.
    return runProcess(probe)
  }
}
