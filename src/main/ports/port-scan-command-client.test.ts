import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspacePortProbe } from '../../shared/workspace/ports/workspace-ports'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import {
  noteWslDistroMayHaveStopped,
  noteWslDistroWoken
} from '../wsl/discovery/wsl-background-distro-gate'
import {
  CALL_DEADLINE_MS,
  IDLE_TEARDOWN_MS,
  PortScanCommandClient,
  isPortScanWorkerUnavailableError
} from './port-scan-command-client'
import {
  PortScanCommandTimeoutError,
  type AttributedWorkspacePortRecord,
  type PortScanWorkerIncomingMessage,
  type PortScanWorkerResponse
} from './port-scan-command-protocol'

type FakeWorkerHandler = (message: PortScanWorkerIncomingMessage) => PortScanWorkerResponse | null

function isIncomingMessage(value: unknown): value is PortScanWorkerIncomingMessage {
  return typeof value === 'object' && value !== null && 'type' in value
}

class FakePortScanWorker extends EventEmitter implements WorkerRequestTransport {
  readonly sent: PortScanWorkerIncomingMessage[] = []
  terminated = false
  handler: FakeWorkerHandler | null = null
  terminateGate: Promise<number> | null = null

  postMessage(message: unknown): void {
    if (!isIncomingMessage(message)) {
      return
    }
    this.sent.push(message)
    const reply = this.handler?.(message)
    if (reply) {
      queueMicrotask(() => this.emit('message', reply))
    }
  }

  async terminate(): Promise<number> {
    this.terminated = true
    const code = this.terminateGate ? await this.terminateGate : 0
    this.emit('exit', code)
    return code
  }

  unref(): void {}
}

const PROBES: WorkspacePortProbe[] = [
  { id: 'wt-1', repoId: 'repo-1', displayName: 'main', path: '/repos/app' }
]

const SAMPLE_PORTS: AttributedWorkspacePortRecord[] = [
  {
    port: { host: '127.0.0.1', port: 3000, pid: 42, processName: 'node', cwd: '/repos/app' },
    owner: {
      worktreeId: 'wt-1',
      repoId: 'repo-1',
      displayName: 'main',
      path: '/repos/app',
      confidence: 'cwd'
    }
  }
]

function installStandardScanHandler(worker: FakePortScanWorker): void {
  let syncedVersion = -1
  let hasReplied = false
  worker.handler = (message) => {
    if (message.type !== 'scan') {
      return null
    }
    if (message.worktrees !== undefined) {
      syncedVersion = message.probesVersion
      hasReplied = false
    } else if (syncedVersion !== message.probesVersion) {
      return {
        type: 'scan',
        id: message.id,
        ok: false,
        needsProbes: true,
        timedOut: false,
        error: 'missing probes'
      }
    }
    if (hasReplied && !message.forceFull && !message.requireMetadata) {
      return {
        type: 'scan',
        id: message.id,
        ok: true,
        unchanged: true,
        platform: 'linux',
        scannedAt: 200,
        canReconcile: true
      }
    }
    hasReplied = true
    return {
      type: 'scan',
      id: message.id,
      ok: true,
      unchanged: false,
      platform: 'linux',
      scannedAt: 100,
      canReconcile: true,
      ports: SAMPLE_PORTS
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('PortScanCommandClient', () => {
  it('syncs probes once on cold start and skips resending on unchanged scans', async () => {
    const workers: FakePortScanWorker[] = []
    const client = new PortScanCommandClient({
      workerFactory: () => {
        const worker = new FakePortScanWorker()
        installStandardScanHandler(worker)
        workers.push(worker)
        return worker
      }
    })

    const first = await client.scanWorkspacePorts(PROBES)
    const second = await client.scanWorkspacePorts(PROBES)

    expect(workers).toHaveLength(1)
    expect(first.ports).toEqual(SAMPLE_PORTS)
    expect(second.ports).toEqual(SAMPLE_PORTS)
    const scanMessages = workers[0].sent.filter((m) => m.type === 'scan')
    expect(scanMessages).toHaveLength(2)
    expect(scanMessages[0].worktrees).toEqual(PROBES)
    expect(scanMessages[0].probesVersion).toBe(1)
    expect(scanMessages[0].forceFull).toBe(true)
    expect(scanMessages[1].worktrees).toBeUndefined()
    expect(scanMessages[1].probesVersion).toBe(1)
    expect(scanMessages[1].forceFull).toBeUndefined()
  })

  it('clears cached worker state on idle retirement and respawns cleanly', async () => {
    vi.useFakeTimers()
    const workers: FakePortScanWorker[] = []
    const client = new PortScanCommandClient({
      workerFactory: () => {
        const worker = new FakePortScanWorker()
        installStandardScanHandler(worker)
        workers.push(worker)
        return worker
      }
    })

    await client.scanWorkspacePorts(PROBES)
    await vi.advanceTimersByTimeAsync(IDLE_TEARDOWN_MS + 1)

    expect(workers[0].terminated).toBe(true)
    const state = Object.fromEntries(Object.entries(client))
    expect(state.activeWorker).toBeNull()
    expect(state.syncedProbes).toBeNull()
    expect(state.lastAttributedPorts).toBeNull()
    expect(state.unsubscribeWslNotes).toBeNull()

    await client.scanWorkspacePorts(PROBES)
    await client.scanWorkspacePorts(PROBES)
    expect(workers).toHaveLength(2)
    const respawnScans = workers[1].sent.filter((m) => m.type === 'scan')
    expect(respawnScans[0].worktrees).toEqual(PROBES)
    expect(respawnScans[1].worktrees).toBeUndefined()
  })

  it('replays settling WSL stops on worker spawn and unsubscribes on retire', async () => {
    vi.useFakeTimers()
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const workers: FakePortScanWorker[] = []
      const client = new PortScanCommandClient({
        workerFactory: () => {
          const worker = new FakePortScanWorker()
          installStandardScanHandler(worker)
          workers.push(worker)
          return worker
        }
      })

      noteWslDistroMayHaveStopped('Ubuntu-Test-Cold')
      await client.scanWorkspacePorts(PROBES)

      expect(workers).toHaveLength(1)
      expect(workers[0].sent[0]).toEqual({
        type: 'wslDistroNote',
        kind: 'stopped',
        distro: 'ubuntu-test-cold'
      })
      expect(workers[0].sent[1]?.type).toBe('scan')

      await vi.advanceTimersByTimeAsync(IDLE_TEARDOWN_MS + 1)
      const countAfterRetire = workers[0].sent.length
      noteWslDistroWoken('Ubuntu-Test-Cold')
      expect(workers[0].sent).toHaveLength(countAfterRetire)

      noteWslDistroMayHaveStopped('Ubuntu-Test-Respawn')
      await client.scanWorkspacePorts(PROBES)
      expect(workers).toHaveLength(2)
      expect(workers[1].sent[0]).toEqual({
        type: 'wslDistroNote',
        kind: 'stopped',
        distro: 'ubuntu-test-respawn'
      })
      expect(workers[1].sent[1]?.type).toBe('scan')
      noteWslDistroWoken('Ubuntu-Test-Respawn')
    } finally {
      if (originalPlatform) {
        Object.defineProperty(process, 'platform', originalPlatform)
      }
    }
  })

  it('preserves PortScanCommandTimeoutError on unchanged-cache retry timeout', async () => {
    let calls = 0
    const client = new PortScanCommandClient({
      workerFactory: () => {
        const worker = new FakePortScanWorker()
        worker.handler = (message) => {
          if (message.type !== 'scan') {
            return null
          }
          calls += 1
          if (calls === 1) {
            return {
              type: 'scan',
              id: message.id,
              ok: true,
              unchanged: true,
              platform: 'linux',
              scannedAt: 100,
              canReconcile: true
            }
          }
          return {
            type: 'scan',
            id: message.id,
            ok: false,
            timedOut: true,
            error: 'lsof timed out after 4000ms'
          }
        }
        return worker
      }
    })

    await expect(client.scanWorkspacePorts(PROBES)).rejects.toBeInstanceOf(
      PortScanCommandTimeoutError
    )
  })

  it('refuses respawn until a retiring worker with hung realpaths exits', async () => {
    vi.useFakeTimers()
    const workers: FakePortScanWorker[] = []
    let activePermits = 0
    let peakPermits = 0
    let finishHungExit!: (code: number) => void
    const hungExit = new Promise<number>((resolve) => {
      finishHungExit = resolve
    })

    const client = new PortScanCommandClient({
      workerFactory: () => {
        const worker = new FakePortScanWorker()
        const isFirst = workers.length === 0
        if (isFirst) {
          worker.terminateGate = hungExit
        }
        installStandardScanHandler(worker)
        const baseHandler = worker.handler
        worker.handler = (message) => {
          if (message.type === 'scan') {
            activePermits += 2
            peakPermits = Math.max(peakPermits, activePermits)
            if (!isFirst) {
              activePermits -= 2
            }
          }
          return baseHandler ? baseHandler(message) : null
        }
        workers.push(worker)
        return worker
      }
    })

    await client.scanWorkspacePorts(PROBES)
    expect(activePermits).toBe(2)

    await vi.advanceTimersByTimeAsync(IDLE_TEARDOWN_MS + 1)
    expect(workers[0].terminated).toBe(true)

    let rejected: unknown
    try {
      await client.scanWorkspacePorts(PROBES)
    } catch (error) {
      rejected = error
    }
    expect(isPortScanWorkerUnavailableError(rejected)).toBe(true)
    expect(workers).toHaveLength(1)
    expect(peakPermits).toBe(2)

    activePermits -= 2
    const exited = new Promise<void>((resolve) => {
      workers[0].once('exit', () => resolve())
    })
    finishHungExit(0)
    await exited

    const afterExit = await client.scanWorkspacePorts(PROBES)
    expect(afterExit.ports).toEqual(SAMPLE_PORTS)
    expect(workers).toHaveLength(2)
    expect(peakPermits).toBe(2)
  })

  it('retains the retirement fence across repeated scans until the retiring worker actually exits', async () => {
    vi.useFakeTimers()
    const workers: FakePortScanWorker[] = []
    let activePermits = 0
    let peakPermits = 0
    let finishHungExit!: (code: number) => void
    const hungExit = new Promise<number>((resolve) => {
      finishHungExit = resolve
    })

    const client = new PortScanCommandClient({
      workerFactory: () => {
        const worker = new FakePortScanWorker()
        const isFirst = workers.length === 0
        if (isFirst) {
          worker.terminateGate = hungExit
        }
        installStandardScanHandler(worker)
        const baseHandler = worker.handler
        worker.handler = (message) => {
          if (message.type === 'scan') {
            activePermits += 2
            peakPermits = Math.max(peakPermits, activePermits)
            if (!isFirst) {
              activePermits -= 2
            }
          }
          return baseHandler ? baseHandler(message) : null
        }
        workers.push(worker)
        return worker
      }
    })

    await client.scanWorkspacePorts(PROBES)
    await vi.advanceTimersByTimeAsync(IDLE_TEARDOWN_MS + 1)
    expect(workers[0].terminated).toBe(true)

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS + 1)
      await expect(client.scanWorkspacePorts(PROBES)).rejects.toSatisfy(
        isPortScanWorkerUnavailableError
      )
      expect(workers).toHaveLength(1)
      expect(peakPermits).toBe(2)
    }

    activePermits -= 2
    const exited = new Promise<void>((resolve) => {
      workers[0].once('exit', () => resolve())
    })
    finishHungExit(0)
    await exited

    const recovered = await client.scanWorkspacePorts(PROBES)
    expect(recovered.ports).toEqual(SAMPLE_PORTS)
    expect(workers).toHaveLength(2)
    expect(peakPermits).toBe(2)
  })

  it('recovers cleanly with full probe resync after worker death mid-scan', async () => {
    const workers: FakePortScanWorker[] = []
    const client = new PortScanCommandClient({
      workerFactory: () => {
        const worker = new FakePortScanWorker()
        const isFirst = workers.length === 0
        if (isFirst) {
          worker.handler = () => null
        } else {
          installStandardScanHandler(worker)
        }
        workers.push(worker)
        return worker
      }
    })

    const firstScan = client.scanWorkspacePorts(PROBES)
    workers[0].emit('error', new Error('Orca Port Scan Host stopped'))
    await expect(firstScan).rejects.toThrow('Orca Port Scan Host stopped')

    const recovered = await client.scanWorkspacePorts(PROBES)
    expect(recovered.ports).toEqual(SAMPLE_PORTS)
    expect(workers).toHaveLength(2)
    const respawnScan = workers[1].sent.find((m) => m.type === 'scan')
    expect(respawnScan?.worktrees).toEqual(PROBES)
    expect(respawnScan?.forceFull).toBe(true)
  })
})
