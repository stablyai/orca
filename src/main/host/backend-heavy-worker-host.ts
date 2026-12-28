import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { BACKEND_HEAVY_WORKER_METHOD } from '#shared/backend/backend-runtime-contract'
import { toError } from '#shared/errors/to-error'
import { HEAVY_WORKER_HOST_NAME } from '../utility-worker-host/heavy-worker-host-name'
import { setHeavyWorkerHost } from '../utility-worker-host/heavy-worker-spawn'
import { HostedWorker } from '../utility-worker-host/hosted-worker'
import type {
  UtilityWorkerPort,
  UtilityWorkerPortEvent
} from '../utility-worker-host/utility-worker-host-protocol'

const HANDOFF_MS = 10_000

export function installBackendHeavyWorkerHost(control: BackendPortRpc) {
  let nextId = 0
  const jobs = new Map<number, { worker: HostedWorker; timer?: ReturnType<typeof setTimeout> }>()
  const call = (params: unknown) => control.call(BACKEND_HEAVY_WORKER_METHOD, params)
  setHeavyWorkerHost({
    pauseMessage: () => null,
    retry: () => {
      void call({ op: 'retry' }).catch(() => {})
    },
    spawn: (filename, { name, workerData }) => {
      const id = ++nextId
      let reason: 'exit' | 'lost' | 'oom' = 'exit'
      const worker = new HostedWorker(
        id,
        { filename: String(filename), name },
        undefined,
        HEAVY_WORKER_HOST_NAME,
        {
          startFailed(error) {
            if (
              error?.code === 'ERR_WORKER_OUT_OF_MEMORY' ||
              error?.code === 'ERR_WORKER_INIT_FAILED'
            ) {
              reason = 'oom'
            }
            worker.fail(error ?? new Error(`${HEAVY_WORKER_HOST_NAME} stopped`), 1)
          },
          portLost() {
            reason = 'lost'
          },
          outOfMemory() {
            reason = 'oom'
          },
          exited() {
            clearTimeout(jobs.get(id)?.timer)
            jobs.delete(id)
            void call({ op: 'ended', id, reason }).catch(() => {})
          },
          ack() {}
        }
      )
      const admission = new AbortController()
      const timer = setTimeout(() => {
        admission.abort()
        worker.fail(new Error(`${HEAVY_WORKER_HOST_NAME} stopped`), 1)
      }, HANDOFF_MS)
      jobs.set(id, { worker, timer })
      void control
        .call(BACKEND_HEAVY_WORKER_METHOD, { op: 'spawn', id, name, workerData }, undefined, {
          waitSignal: admission.signal
        })
        .catch((error) => worker.fail(toError(error), 1))
      return worker
    }
  })
  return (id: number, port?: UtilityWorkerPort<unknown>, error?: string): void => {
    const job = jobs.get(id)
    if (!job || (port && !job.timer)) {
      port?.close()
      return
    }
    if (port) {
      clearTimeout(job.timer)
      job.timer = undefined
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop host transfers this private utility worker port.
      job.worker.attach(port as UtilityWorkerPort<UtilityWorkerPortEvent>, HEAVY_WORKER_HOST_NAME)
    } else if (error) {
      job.worker.failAfterDrain(new Error(error), 1)
    }
  }
}
