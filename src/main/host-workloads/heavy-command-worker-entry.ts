import { parentPort, workerData } from 'node:worker_threads'
import { HeavyCommandQueue } from './heavy-command-queue'
import { heavyCommandHostPaths } from './heavy-command-host-paths'
import { heavyCommandPaths } from './heavy-command-paths'
import { collectHeavyCommandPressure } from './heavy-command-pressure'
import { readHeavyCommandOwner } from './heavy-command-owner'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import { HeavyCommandNotReadyError } from './heavy-command-worker-protocol'
import type {
  HeavyCommandWorkerRequest,
  HeavyCommandWorkerResponse
} from './heavy-command-worker-protocol'

const port = parentPort
if (!port) {
  throw new Error('The command queue worker requires a parent port')
}
installWorkerSendLedger('orca-heavy-command-queue')
const data: unknown = workerData
const windowsLauncher =
  data &&
  typeof data === 'object' &&
  'windowsLauncher' in data &&
  typeof data.windowsLauncher === 'string'
    ? data.windowsLauncher
    : null
if (
  data &&
  typeof data === 'object' &&
  'resourcesPath' in data &&
  typeof data.resourcesPath === 'string' &&
  !('resourcesPath' in process)
) {
  Object.defineProperty(process, 'resourcesPath', { value: data.resourcesPath })
}
let opening: Promise<HeavyCommandQueue> | null = null
let hostMode: boolean | null = null

async function handle(request: HeavyCommandWorkerRequest): Promise<HeavyCommandWorkerResponse> {
  try {
    if (hostMode !== null && request.host !== hostMode) {
      throw new Error('The command queue worker mode changed')
    }
    hostMode = request.host
    opening ??= HeavyCommandQueue.open(request.host ? heavyCommandHostPaths() : heavyCommandPaths())
    const queue = await opening
    if (request.host && request.kind === 'status' && request.monitor) {
      const status = queue.status()
      if (!status.jobs.length) {
        return { id: request.id, ok: true, kind: 'status', status }
      }
    }
    if (request.host) {
      await queue.pruneExited()
      await queue.samplePressure(() => collectHeavyCommandPressure(windowsLauncher))
    }
    const result = { id: request.id, ok: true } as const
    switch (request.kind) {
      case 'status':
        return { ...result, kind: request.kind, status: queue.status() }
      case 'configure':
        if (!request.host) {
          throw new Error('Only the host can configure its command queue')
        }
        return { ...result, kind: request.kind, status: await queue.configure(request.policy) }
      case 'control':
        if (!request.host) {
          throw new Error('Only the host can control its command queue')
        }
        return {
          ...result,
          kind: request.kind,
          status: await queue.control(request.jobId, request.action)
        }
      case 'enqueue':
        return {
          ...result,
          kind: request.kind,
          lease: await queue.enqueue({ ...request.input, owner: await readHeavyCommandOwner() })
        }
      case 'admit':
        return { ...result, kind: request.kind, admission: await queue.admit(request.lease) }
      case 'inheritedLease':
        return { ...result, kind: request.kind, valid: queue.inheritedLease(request.lease) }
      case 'started':
        await queue.started(request.lease, request.pid)
        return { ...result, kind: request.kind }
      case 'release':
        await queue.release(request.lease)
        return { ...result, kind: request.kind }
    }
  } catch (error) {
    const previous = opening
    opening = null
    if (previous) {
      await previous.then(
        (queue) => queue.close(),
        () => undefined
      )
    }
    return {
      id: request.id,
      ok: false,
      notReady: error instanceof HeavyCommandNotReadyError,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

port.on('message', async (request: HeavyCommandWorkerRequest) => {
  port.postMessage(await handle(request))
})
