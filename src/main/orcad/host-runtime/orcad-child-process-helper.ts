import { setDefaultProcessLauncher } from '@orca/process-host'
import { launchPlainProcessSpecOnPosixWorker } from '../../git/command-runner/process-capture/process-spec-worker-launch'
import { enableChildProcessHelper } from '../../worker-thread-child-process/child-process-helper'
import {
  spawnWorkerReadyNow,
  workerDisabled
} from '../../worker-thread-child-process/worker-thread-child-process'

/** Call early: starting the helper is itself a fork, cheapest while this server is small. */
export function startOrcadChildProcessHelper(): void {
  if (workerDisabled() || !enableChildProcessHelper()) {
    return
  }
  setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
  spawnWorkerReadyNow()
}
