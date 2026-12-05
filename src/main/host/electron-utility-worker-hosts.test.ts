import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  UtilityWorkerHostRequest,
  UtilityWorkerPortEvent
} from '../utility-worker-host/utility-worker-host-protocol'

const electronMock = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  class FakePort extends EventEmitter {
    peer?: FakePort
    closed = false
    start(): void {}
    close(): void {
      if (this.closed) {
        return
      }
      this.closed = true
      this.peer?.emit('close')
    }
    postMessage(data: unknown): void {
      if (!this.closed) {
        this.peer?.emit('message', { data })
      }
    }
  }
  class FakeUtilityChild extends EventEmitter {
    posted: UtilityWorkerHostRequest[] = []
    killed = false
    stderr = new EventEmitter()
    constructor(readonly serviceName: string) {
      super()
    }
    postMessage(message: UtilityWorkerHostRequest): void {
      this.posted.push(message)
    }
    kill(): boolean {
      this.killed = true
      return true
    }
  }
  const children: FakeUtilityChild[] = []
  const portPairs: { port1: FakePort; port2: FakePort }[] = []
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    FakePort,
    FakeUtilityChild,
    children,
    portPairs,
    ipcHandlers,
    appEmitter: new EventEmitter()
  }
})

vi.mock('electron', () => ({
  app: electronMock.appEmitter,
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    removeHandler: (channel: string) => {
      electronMock.ipcHandlers.delete(channel)
    },
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      electronMock.ipcHandlers.set(channel, handler)
    }
  },
  utilityProcess: {
    fork: (_entry: string, _args: string[], options?: { serviceName?: string }) => {
      const child = new electronMock.FakeUtilityChild(options?.serviceName ?? '')
      electronMock.children.push(child)
      return child
    }
  },
  MessageChannelMain: class {
    port1 = new electronMock.FakePort()
    port2 = new electronMock.FakePort()
    constructor() {
      this.port1.peer = this.port2
      this.port2.peer = this.port1
      electronMock.portPairs.push({ port1: this.port1, port2: this.port2 })
    }
  }
}))

vi.mock('../observability', () => ({
  resolveObservabilityConsent: () => ({ localFileEnabled: false })
}))

import { installElectronHeavyWorkerHost } from './electron-utility-worker-hosts'
import { HEAVY_WORKER_HOST_NAME } from '../utility-worker-host/heavy-worker-host-name'
import {
  heavyWorkersPauseMessage,
  retryHeavyWorkers,
  spawnHeavyWorker
} from '../utility-worker-host/heavy-worker-spawn'
import {
  isWorktreeCatalogHostAvailable,
  requestDetectedGitWorktreesFromWorker,
  setWorktreeCatalogWorkerSpawner
} from '../workspaces/catalog/worker/worktree-catalog-host-transport'

const sampleRequest = {
  repo: {
    id: 'repo-1',
    path: '/tmp/repo-1',
    displayName: 'repo-1',
    addedAt: 0,
    kind: 'git' as const
  },
  settings: {
    worktreeVisibilityDefaults: undefined,
    workspaceDir: '/tmp/workspaces',
    nestWorkspaces: false,
    workspaceDirHistory: []
  },
  gitWorktrees: [
    {
      path: '/tmp/repo-1',
      head: 'abc123',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
  ],
  metaFlagsById: {}
}

afterEach(() => {
  setWorktreeCatalogWorkerSpawner(null)
  electronMock.children.length = 0
  electronMock.portPairs.length = 0
  electronMock.ipcHandlers.clear()
  electronMock.appEmitter.removeAllListeners()
})

describe('installElectronHeavyWorkerHost worktree catalog folding', () => {
  it('shares one heavy utility host with a per-spawn catalog budget and couples pause, resume, and quit', async () => {
    installElectronHeavyWorkerHost()
    expect(isWorktreeCatalogHostAvailable()).toBe(true)

    const scanWorker = spawnHeavyWorker('/tmp/workspace-space-scan-worker-entry.js', {
      name: 'orca-workspace-space-scan'
    })
    const firstListing = requestDetectedGitWorktreesFromWorker(sampleRequest)

    // Both workers run inside the single heavy utility host process.
    expect(electronMock.children).toHaveLength(1)
    expect(electronMock.children[0]!.serviceName).toBe(HEAVY_WORKER_HOST_NAME)
    const child0 = electronMock.children[0]!
    child0.emit('message', { type: 'ready' })

    const spawns = child0.posted.filter((msg) => msg.type === 'spawn')
    expect(spawns).toHaveLength(2)
    expect(spawns[0]).toMatchObject({ name: 'orca-workspace-space-scan' })
    expect(spawns[0]?.relayBudgetBytes).toBeUndefined()
    expect(spawns[1]).toMatchObject({
      name: 'orca-worktree-catalog',
      relayBudgetBytes: 32 * 2 ** 20
    })

    // Terminate the scan worker cleanly and crash the host 3 times to hit the crash cap.
    const scanDone = scanWorker.terminate()
    electronMock.portPairs[0]!.port1.postMessage({
      type: 'exit',
      code: 0
    } satisfies UtilityWorkerPortEvent)
    await scanDone

    electronMock.portPairs[1]!.port1.close()
    await expect(firstListing).rejects.toThrow(/stopped/i)
    expect(heavyWorkersPauseMessage()).toBeNull()
    expect(isWorktreeCatalogHostAvailable()).toBe(true)

    for (let crash = 2; crash <= 3; crash += 1) {
      const attempt = requestDetectedGitWorktreesFromWorker(sampleRequest)
      const nextChild = electronMock.children.at(-1)!
      nextChild.emit('message', { type: 'ready' })
      electronMock.portPairs.at(-1)!.port1.close()
      await expect(attempt).rejects.toThrow(/stopped|spawner replaced/i)
    }

    // After 3 crashes in 5 minutes, heavy host pauses and catalog falls back in-process.
    expect(heavyWorkersPauseMessage()).not.toBeNull()
    expect(isWorktreeCatalogHostAvailable()).toBe(false)

    // Retrying heavy workers restores both the heavy host and the catalog spawner.
    retryHeavyWorkers()
    expect(heavyWorkersPauseMessage()).toBeNull()
    expect(isWorktreeCatalogHostAvailable()).toBe(true)

    // Shutdown on will-quit disables catalog transport permanently.
    electronMock.appEmitter.emit('will-quit')
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
    retryHeavyWorkers()
    expect(isWorktreeCatalogHostAvailable()).toBe(false)
  })
})
