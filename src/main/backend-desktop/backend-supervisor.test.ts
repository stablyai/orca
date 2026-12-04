import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = await vi.hoisted(async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')
  const children: FakeChild[] = []
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  const appEmitter = new NodeEventEmitter()
  const breadcrumbs: { name: string; data: unknown }[] = []

  class FakeChild extends NodeEventEmitter {
    pid = 1000 + children.length
    killed = false
    posted: { message: unknown; ports: unknown[] }[] = []
    stderr = new NodeEventEmitter()
    postMessage = vi.fn((message: unknown, ports: unknown[] = []) => {
      this.posted.push({ message, ports })
    })
    kill = vi.fn(() => {
      if (this.killed) {
        return false
      }
      this.killed = true
      queueMicrotask(() => this.emit('exit', 1))
      return true
    })
  }

  class FakePort extends NodeEventEmitter {
    peer?: FakePort
    closed = false
    start(): void {}
    postMessage(message: unknown): void {
      if (this.closed) {
        throw new Error('Port closed')
      }
      queueMicrotask(() => {
        if (!this.peer || this.peer.closed) {
          return
        }
        this.peer.emit('message', { data: message })
      })
    }
    close(): void {
      if (this.closed) {
        return
      }
      this.closed = true
      this.emit('close')
      this.peer?.close()
    }
  }

  class FakeMessageChannelMain {
    port1 = new FakePort()
    port2 = new FakePort()
    constructor() {
      this.port1.peer = this.port2
      this.port2.peer = this.port1
    }
  }

  return { children, ipcHandlers, appEmitter, breadcrumbs, FakeChild, FakeMessageChannelMain }
})

vi.mock('electron', () => ({
  app: Object.assign(state.appEmitter, {
    getVersion: () => '1.0.0',
    getPath: () => '/tmp/orca-test-userdata',
    getAppPath: () => '/tmp/orca-test-app',
    isPackaged: false
  }),
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      state.ipcHandlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      state.ipcHandlers.delete(channel)
    })
  },
  MessageChannelMain: state.FakeMessageChannelMain,
  utilityProcess: {
    fork: vi.fn(() => {
      const child = new state.FakeChild()
      state.children.push(child)
      return child
    })
  },
  BrowserWindow: {
    fromWebContents: () => ({})
  }
}))

vi.mock('../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: vi.fn((name: string, data: unknown) => {
    state.breadcrumbs.push({ name, data })
  })
}))

vi.mock('./backend-bootstrap', () => ({
  capturedBootstrap: {
    protocol: 1,
    requiredCapabilities: ['usage'],
    services: ['usage'],
    build: '1.0.0',
    paths: { userData: '/tmp/orca-test-userdata' },
    appPath: '/tmp/orca-test-app',
    isPackaged: false
  },
  captureBackendBootstrap: vi.fn(),
  sendBackendBootstrap: vi.fn(
    (child: { postMessage: (msg: unknown, ports: unknown[]) => void }, port: unknown) => {
      child.postMessage({ type: 'bootstrap' }, [port])
    }
  )
}))

import { BackendSupervisor } from './backend-supervisor'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'

const emptyStore: UsageWorktreeSource = {
  getRepos: () => [],
  getAllWorktreeMeta: () => ({}),
  getRememberedWorktreeDisplayNames: () => new Map(),
  whenLoaded: () => Promise.resolve()
}

function isBootstrapPort(
  value: unknown
): value is EventEmitter & { postMessage(msg: unknown): void } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'on' in value &&
    typeof value.on === 'function' &&
    'postMessage' in value &&
    typeof value.postMessage === 'function'
  )
}

describe('BackendSupervisor crash detection without idle heartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    state.children.length = 0
    state.ipcHandlers.clear()
    state.breadcrumbs.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('detects a backend crash via utilityProcess exit with zero idle heartbeat polling', async () => {
    const supervisor = new BackendSupervisor(emptyStore, { stallTimeoutMs: 5_000 })

    // Kick off backend via a control call and immediately resolve it from the backend port.
    const callPromise = supervisor.callControl('claudeUsage:getSummary', {})
    const child = state.children[0]
    expect(child).toBeDefined()

    const bootstrapPort = child.posted[0]?.ports[0]
    if (!isBootstrapPort(bootstrapPort)) {
      throw new Error('Expected bootstrap port to be transferred to backend child.')
    }
    bootstrapPort.on('message', (event: { data: { id?: string; method?: string } }) => {
      if (event.data?.id && event.data.method === 'claudeUsage:getSummary') {
        bootstrapPort.postMessage({
          id: event.data.id,
          ok: true,
          result: { ok: true },
          _meta: { runtimeId: 'inc-1' }
        })
      }
    })

    child.emit('message', {
      type: 'ready',
      protocol: 1,
      capabilities: ['usage'],
      incarnation: 'inc-1'
    })
    await expect(callPromise).resolves.toEqual({ ok: true })

    // While idle (before the 2-minute idle-stop), zero heartbeat messages are posted to the child.
    const postedBeforeIdle = child.postMessage.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(child.postMessage.mock.calls.length).toBe(postedBeforeIdle)
    expect(child.kill).not.toHaveBeenCalled()

    // Crash the child unexpectedly; exit event detects it immediately without any heartbeat.
    child.emit('exit', 137)
    expect(state.breadcrumbs).toContainEqual(
      expect.objectContaining({
        name: 'backend_process_exited',
        data: expect.objectContaining({ exitCode: 137, expected: false })
      })
    )

    await supervisor.stop()
  })

  it('kills a wedged backend when an in-flight control RPC fails the liveness probe', async () => {
    const supervisor = new BackendSupervisor(emptyStore, {
      stallTimeoutMs: 5_000,
      probeTimeoutMs: 1_000
    })

    const hangingCall = supervisor.callControl('claudeUsage:getSummary', {})
    const child = state.children[0]
    child.emit('message', {
      type: 'ready',
      protocol: 1,
      capabilities: ['usage'],
      incarnation: 'inc-2'
    })
    await Promise.resolve()

    await vi.advanceTimersByTimeAsync(5_999)
    expect(child.kill).not.toHaveBeenCalled()

    const rejection = expect(hangingCall).rejects.toThrow(/disconnected/i)
    await vi.advanceTimersByTimeAsync(1)
    expect(child.kill).toHaveBeenCalledTimes(1)
    await rejection

    await supervisor.stop()
  })
})
