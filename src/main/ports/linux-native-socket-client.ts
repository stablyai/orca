import { readFile } from 'node:fs/promises'
import { LazyWorkerThreadHost } from '../worker-threads/lazy-worker-thread-host'
import { createPortScanWorker } from './port-scan-command-client'
import type { PortScanCommandRequest, PortScanCommandResponse } from './port-scan-command-protocol'

let spawningTask: Int32Array | undefined
let sequence = 0
let pending: PromiseWithResolvers<PortScanCommandResponse> | undefined

// Once main falls back, leave the worker alive to reap even a very late child.
const host = new LazyWorkerThreadHost<PortScanCommandResponse>({
  factory: createPortScanWorker,
  idleTeardownMs: 1_000,
  isIdle: () => !pending,
  onMessage(response) {
    if (response.id === sequence) {
      pending?.resolve(response)
    }
  },
  onExit: () => disconnect(new Error('Native port worker exited')),
  onError: disconnect,
  onUnavailable: disconnect
})

function disconnect(error: unknown): void {
  spawningTask = undefined
  host.destroy()
  pending?.reject(error)
}

export async function runNativeSocketCommand(
  binary: string,
  input: string,
  expiresAt: number
): Promise<PortScanCommandResponse> {
  if (pending) {
    throw new Error('Native port worker busy')
  }
  const worker = host.ensure()
  if (!worker) {
    throw new Error('Native port worker unavailable')
  }
  host.clearIdleTimer()
  pending = Promise.withResolvers<PortScanCommandResponse>()
  try {
    spawningTask ??= new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
    worker.postMessage({
      id: ++sequence,
      command: binary,
      args: [],
      nativeSocketListing: { input, expiresAt, spawningTask }
    } satisfies PortScanCommandRequest)
    return await pending.promise
  } finally {
    pending = undefined
    host.scheduleIdleTeardown()
  }
}

// During fork/exec the child can transiently hold Orca's own listening descriptors.
export function pendingSocketHelpers(): Promise<Set<string>> | undefined {
  const task = spawningTask
  if (!task) {
    return undefined
  }
  const tid = Atomics.load(task, 0)
  if (!tid) {
    return undefined
  }
  return readFile(`/proc/self/task/${tid}/children`, 'utf8')
    .then((children) => new Set(children.trim().split(/\s+/)))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        Atomics.compareExchange(task, 0, tid, 0)
      }
      return new Set<string>()
    })
}
