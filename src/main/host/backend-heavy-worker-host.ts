import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_HEAVY_WORKER_METHOD,
  type BackendHeavyWorkerEndReason
} from '#shared/backend/backend-runtime-contract'
import { toError } from '#shared/errors/to-error'
import { HEAVY_WORKER_HOST_NAME } from '../utility-worker-host/heavy-worker-host-name'
import { setHeavyWorkerHost } from '../utility-worker-host/heavy-worker-spawn'
import { HostedWorker, isResourceStartFailure } from '../utility-worker-host/hosted-worker'
import type {
  UtilityWorkerPort,
  UtilityWorkerPortEvent
} from '../utility-worker-host/utility-worker-host-protocol'

const HANDOFF_MS = 10_000

export function installBackendHeavyWorkerHost(control: Pick<BackendPortRpc, 'call'>) {
  let nextId = 0
  let generation = 0
  let paused: string | null = null
  let pending: Promise<string | null> | undefined
  const jobs = new Map<number, { worker: HostedWorker; timer?: ReturnType<typeof setTimeout> }>()
  const call = (params: unknown) => control.call(BACKEND_HEAVY_WORKER_METHOD, params)
  setHeavyWorkerHost({
    pauseMessage: () => paused ?? pending ?? null,
    retry: () => {
      generation++
      paused = null
      pending = undefined
      void call({ op: 'retry' }).catch(() => {})
    },
    spawn: (filename, { name, workerData }) => {
      const id = ++nextId
      const attempt = generation
      let reported = false
      const report = (reason: BackendHeavyWorkerEndReason): void => {
        if (reported) {
          return
        }
        reported = true
        const result = call({ op: 'ended', id, reason }).catch(() => null)
        if (reason === 'exit' && name !== 'orca-workspace-space-scan') {
          return
        }
        // Let main count this crash before Space measures its next folder.
        const status = result.then((message) => {
          if (pending === status) {
            pending = undefined
            if (typeof message === 'string') {
              paused = message
            }
          }
          return paused
        })
        pending = status
      }
      const worker = new HostedWorker(
        id,
        { filename: String(filename), name },
        undefined,
        HEAVY_WORKER_HOST_NAME,
        {
          startFailed(error) {
            report(isResourceStartFailure(error?.code) ? error.code : 'start-failed')
            worker.fail(error ?? new Error(`${HEAVY_WORKER_HOST_NAME} stopped`), 1)
          },
          portLost() {
            report('lost')
          },
          outOfMemory() {
            report('oom')
          },
          exited() {
            clearTimeout(jobs.get(id)?.timer)
            jobs.delete(id)
            report('exit')
          },
          terminating() {
            void call({ op: 'terminating', id, unanswered: worker.unanswered }).catch(() => {})
          },
          ack() {}
        }
      )
      const admission = new AbortController()
      const timer = setTimeout(() => {
        // A busy backend can have the port waiting in its incoming message queue.
        setImmediate(() => {
          if (jobs.get(id)?.timer) {
            admission.abort()
            worker.fail(new Error(`${HEAVY_WORKER_HOST_NAME} stopped`), 1)
          }
        })
      }, HANDOFF_MS)
      jobs.set(id, { worker, timer })
      void control
        .call(BACKEND_HEAVY_WORKER_METHOD, { op: 'spawn', id, name, workerData }, undefined, {
          waitSignal: admission.signal
        })
        .then(
          (message) => {
            if (typeof message === 'string') {
              if (attempt === generation) {
                paused = message
              }
              worker.fail(new Error(message), 1)
            }
          },
          (error) => worker.fail(toError(error), 1)
        )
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
      if (job.worker.terminating) {
        port.close()
        job.worker.finish(0)
        return
      }
      clearTimeout(job.timer)
      job.timer = undefined
      port.postMessage({ type: 'start' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop host transfers this private utility worker port.
      job.worker.attach(port as UtilityWorkerPort<UtilityWorkerPortEvent>, HEAVY_WORKER_HOST_NAME)
    } else if (error) {
      job.worker.failAfterDrain(new Error(error), 1)
    }
  }
}
