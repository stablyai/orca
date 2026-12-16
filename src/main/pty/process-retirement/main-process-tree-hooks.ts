import { setPosixProcessTableReader } from '@orca/process-host/process-tree-termination'
import {
  createSettleNotifier,
  DEADLINE_PASSED,
  monotonicNow
} from '../../../shared/concurrency/deadline-settle-notifier'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { launchPlainProcessSpecOnPosixWorker } from '../../git/command-runner/process-capture/process-spec-worker-launch'
import {
  whenSpawnWorkerReady,
  WorkerThreadChildProcessHost
} from '../../worker-thread-child-process/worker-thread-child-process'
import { installMainProcessTreeKillGate } from './own-chromium-tree-kill-guard'
import { readTerminalPs } from './terminal-process-rows'

export function installMainProcessTreeHooks(): void {
  installMainProcessTreeKillGate()
  if (process.platform !== 'darwin') {
    return
  }
  // A direct ps spawn after SIGKILL can block the main thread under memory pressure.
  const worker = new WorkerThreadChildProcessHost()
  let waitReady: ReturnType<typeof createSettleNotifier<boolean>> | undefined
  setPosixProcessTableReader((args, timeoutMs, maxOutputBytes) =>
    withTimeout(
      readTerminalPs(args, timeoutMs, {
        deadline: monotonicNow() + timeoutMs,
        maxOutputBytes,
        async prepareLaunch(deadline) {
          // The shared worker may itself be blocked launching an unrelated process.
          waitReady ??= createSettleNotifier(
            whenSpawnWorkerReady(worker).finally(() => {
              waitReady = undefined
            })
          )
          if ((await waitReady(deadline)) === DEADLINE_PASSED) {
            return null
          }
          return (spec, capture) => launchPlainProcessSpecOnPosixWorker(spec, capture, worker)
        }
      }),
      timeoutMs,
      null
    )
  )
}
