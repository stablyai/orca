import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import type { HeavyCommandPolicy } from '../../shared/host-workloads/heavy-command-types'
import type { HeavyCommandLease } from './heavy-command-queue'
import { windowsHostMemoryLauncher } from './heavy-command-windows-memory'
import type {
  HeavyCommandRequestBody,
  HeavyCommandWorkerRequest,
  HeavyCommandWorkerResponse
} from './heavy-command-worker-protocol'

export class HeavyCommandWorkerClient {
  private readonly requests = new WorkerThreadRequestQueue<
    HeavyCommandWorkerRequest,
    HeavyCommandWorkerResponse
  >({
    factory: () =>
      spawnWorkerThread(
        resolveWorkerThreadEntryPath(
          currentWorkerEntryLayout(__dirname),
          'heavy-command-worker-entry.js'
        ),
        {
          name: 'orca-heavy-command-queue',
          resourceLimits: { maxOldGenerationSizeMb: 64 },
          workerData: {
            windowsLauncher: windowsHostMemoryLauncher(),
            resourcesPath: 'resourcesPath' in process ? process.resourcesPath : undefined
          }
        }
      ),
    idleTeardownMs: 60_000,
    maxConsecutiveDeaths: 2,
    awaitRetirement: true,
    keepProcessAliveDuringRequests: true,
    queueCap: { maxQueuedCalls: 256, describeFull: () => 'The command queue worker is busy' },
    createUnavailableError: (message) => new Error(`Command queue worker unavailable: ${message}`),
    describeTimeout: () => 'The command queue worker timed out',
    describeExit: (code) => `Command queue worker exited with code ${code}`,
    describeCrashLoop: (message) => `Command queue worker failed: ${message}`,
    onUnavailable: (error) => console.warn('[heavy-commands] Worker:', error)
  })

  constructor(private readonly host: boolean) {}

  private async request(body: HeavyCommandRequestBody) {
    const response = await this.requests.dispatch(
      (id) => ({ ...body, id, host: this.host }),
      10_000
    )
    if (!response.ok) {
      throw new Error(response.error)
    }
    if (response.kind !== body.kind) {
      throw new Error('The command queue worker returned a mismatched response')
    }
    return response
  }

  async status() {
    const response = await this.request({ kind: 'status' })
    if (!('status' in response)) {
      throw new Error('Missing command queue status')
    }
    return response.status
  }

  async configure(policy: HeavyCommandPolicy) {
    const response = await this.request({ kind: 'configure', policy })
    if (!('status' in response)) {
      throw new Error('Missing command queue status')
    }
    return response.status
  }

  async control(jobId: string, action: 'bypass' | 'cancel') {
    const response = await this.request({ kind: 'control', jobId, action })
    if (!('status' in response)) {
      throw new Error('Missing command queue status')
    }
    return response.status
  }

  async enqueue(input: Extract<HeavyCommandRequestBody, { kind: 'enqueue' }>['input']) {
    const response = await this.request({ kind: 'enqueue', input })
    if (!('lease' in response)) {
      throw new Error('Missing command queue lease')
    }
    return response.lease
  }

  async admit(lease: HeavyCommandLease) {
    const response = await this.request({ kind: 'admit', lease })
    if (!('admission' in response)) {
      throw new Error('Missing command admission')
    }
    return response.admission
  }

  async inheritedLease(lease: HeavyCommandLease) {
    const response = await this.request({ kind: 'inheritedLease', lease })
    if (!('valid' in response)) {
      throw new Error('Missing inherited command reservation')
    }
    return response.valid
  }

  async started(lease: HeavyCommandLease, pid: number): Promise<void> {
    await this.request({ kind: 'started', lease, pid })
  }

  async release(lease: HeavyCommandLease): Promise<void> {
    await this.request({ kind: 'release', lease })
  }

  async close(): Promise<void> {
    this.requests.dispose()
    await this.requests.retired()
  }
}
