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

/** For probes that only read, as a lost worker makes it ask again: CreateProcessW blocks its calling thread, so Windows starts them on the worker. POSIX already launches off main. */
export async function runReadOnlyProbe(
  probe: ProcessSpec & { timeoutMs: number },
  startAllowanceMs = WORKER_START_ALLOWANCE_MS
): Promise<ProcessResult> {
  if (process.platform !== 'win32' || workerDisabled() || !canSpawnOnWorkerThread()) {
    return runProcess(probe)
  }
  try {
    return await runProcess({
      ...probe,
      timeoutMs: startAllowanceMs + probe.timeoutMs,
      launch: (spec, outputCapture) =>
        launchProcessSpecOnWindowsWorker(spec, undefined, () => {}, true, outputCapture, {
          runTimeoutMs: probe.timeoutMs,
          boundOutputAfterExit: true
        })
    })
  } catch (error) {
    if (!isWorkerLossError(error)) {
      throw error
    }
    // The worker was lost, not the program. The probe only reads, so it can run again here.
    return runProcess(probe)
  }
}
