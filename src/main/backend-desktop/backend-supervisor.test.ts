import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = await vi.hoisted(async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')
  const children: FakeChild[] = []
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipcListeners = new Map<string, Set<(...args: unknown[]) => void>>()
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

  return {
    children,
    ipcHandlers,
    ipcListeners,
    appEmitter,
    breadcrumbs,
    FakeChild,
    FakeMessageChannelMain
  }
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
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      let set = state.ipcListeners.get(channel)
      if (!set) {
        set = new Set()
        state.ipcListeners.set(channel, set)
      }
      set.add(listener)
    }),
    off: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      state.ipcListeners.get(channel)?.delete(listener)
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
import { stopBackendUtilityChild } from './backend-desktop-capabilities'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'
import {
  BACKEND_CONNECTION_CHANGED,
  BACKEND_STALL_REPORT,
  type BackendConnectionState
} from '../../shared/backend/backend-service-contract'
import { readDesktopCoreOwner } from '../../shared/backend/desktop-core-owner-switch'
import type { WebContents } from 'electron'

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
    state.ipcListeners.clear()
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

function createFakeTrustedWindow(id: number) {
  const posted: { channel: string; data: unknown }[] = []
  const frame = {
    postMessage: vi.fn((channel: string, data: unknown) => {
      posted.push({ channel, data })
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal WebContents test double for connection state broadcasts.
  const contents = { id, isDestroyed: () => false, mainFrame: frame } as unknown as WebContents
  return { contents, posted }
}

function emitRuntimeReady(child: EventEmitter, incarnation: string): void {
  child.emit('message', {
    type: 'ready',
    protocol: 1,
    capabilities: ['usage', 'runtime'],
    incarnation
  })
}

async function stopSupervisorWithFakeTimers(supervisor: BackendSupervisor): Promise<void> {
  const stopPromise = supervisor.stop()
  await vi.advanceTimersByTimeAsync(20_000)
  await stopPromise
}

describe('BackendSupervisor runtime role state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    state.children.length = 0
    state.ipcHandlers.clear()
    state.ipcListeners.clear()
    state.breadcrumbs.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('defaults desktop core owner switch to main and enables backend only for exact opt-in', () => {
    const warnings: string[] = []
    expect(readDesktopCoreOwner({}, (msg) => warnings.push(msg))).toBe('main')
    expect(
      readDesktopCoreOwner({ ORCA_DESKTOP_CORE_OWNER: 'backend' }, (msg) => warnings.push(msg))
    ).toBe('backend')
    expect(
      readDesktopCoreOwner({ ORCA_DESKTOP_CORE_OWNER: 'invalid' }, (msg) => warnings.push(msg))
    ).toBe('main')
    expect(warnings).toHaveLength(1)
  })

  it('starts eagerly, never idle-stops, requires runtime capability, and publishes state to windows', async () => {
    const win = createFakeTrustedWindow(101)
    const transitions: BackendConnectionState[] = []
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      startupProgressTimeoutMs: 5_000,
      listTrustedWindows: () => [win.contents]
    })
    supervisor.onConnectionStateChanged((next) => transitions.push(next))

    expect(state.children).toHaveLength(1)
    expect(supervisor.getConnectionState().phase).toBe('starting')

    const child = state.children[0]
    child.emit('message', {
      type: 'ready',
      protocol: 1,
      capabilities: ['usage'],
      incarnation: 'inc-missing-cap'
    })
    expect(supervisor.getConnectionState().phase).toBe('starting')

    await vi.advanceTimersByTimeAsync(4_000)
    child.emit('message', {
      type: 'startup-progress',
      incarnation: 'inc-rt-1',
      stage: 'migrations'
    })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(child.kill).not.toHaveBeenCalled()

    emitRuntimeReady(child, 'inc-rt-1')
    expect(supervisor.getConnectionState()).toEqual({
      connected: true,
      unavailable: false,
      phase: 'ready',
      incarnation: 'inc-rt-1'
    })
    expect(win.posted).toEqual([
      { channel: BACKEND_CONNECTION_CHANGED, data: { connected: true, unavailable: false } }
    ])
    expect(transitions.at(-1)?.phase).toBe('ready')

    // Complete a control call to exercise scheduleIdleStopIfUnused(), then verify runtime never idle-stops.
    const bootstrapPort = child.posted[0]?.ports[0]
    if (isBootstrapPort(bootstrapPort)) {
      bootstrapPort.on('message', (event: { data: { id?: string } }) => {
        if (event.data?.id) {
          bootstrapPort.postMessage({
            id: event.data.id,
            ok: true,
            result: { ok: true },
            _meta: { runtimeId: 'inc-rt-1' }
          })
        }
      })
    }
    await expect(supervisor.callControl('claudeUsage:getSummary', {})).resolves.toEqual({
      ok: true
    })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(child.kill).not.toHaveBeenCalled()
    expect(state.children).toHaveLength(1)
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('restarts with exponential backoff without open views, gives up after 3 failures in 5 minutes, and recovers on explicit restart', async () => {
    const win = createFakeTrustedWindow(202)
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      restartBaseDelayMs: 250,
      maxRestartsInWindow: 3,
      listTrustedWindows: () => [win.contents]
    })

    // A crash older than 5 minutes expires and does not count toward the 3-in-5m give-up window.
    emitRuntimeReady(state.children[0], 'inc-old')
    state.children[0].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(500)
    expect(state.children).toHaveLength(2)
    emitRuntimeReady(state.children[1], 'inc-0')
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1)

    state.children[1].emit('exit', 137)
    expect(supervisor.getConnectionState().phase).toBe('reconnecting')
    expect(state.breadcrumbs).toContainEqual(
      expect.objectContaining({
        name: 'backend_process_exited',
        data: expect.objectContaining({ exitCode: 137, expected: false, incarnation: 'inc-0' })
      })
    )

    await vi.advanceTimersByTimeAsync(499)
    expect(state.children).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.children).toHaveLength(3)

    state.children[2].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state.children).toHaveLength(4)

    state.children[3].emit('exit', 1)
    expect(supervisor.getConnectionState()).toEqual({
      connected: false,
      unavailable: true,
      phase: 'unavailable',
      incarnation: null
    })
    expect(win.posted.at(-1)).toEqual({
      channel: BACKEND_CONNECTION_CHANGED,
      data: { connected: false, unavailable: true }
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.children).toHaveLength(4)
    await expect(supervisor.callRuntimeControl('runtime-call.dispatch', {})).rejects.toThrow(
      'Quibo backend disconnected'
    )
    expect(state.children).toHaveLength(4)

    const restartPromise = supervisor.restart()
    expect(state.children).toHaveLength(5)
    emitRuntimeReady(state.children[4], 'inc-recovered')
    await expect(restartPromise).resolves.toBeUndefined()
    expect(supervisor.getConnectionState().incarnation).toBe('inc-recovered')
    await stopSupervisorWithFakeTimers(supervisor)
    await expect(supervisor.callControl('claudeUsage:getSummary', {})).rejects.toThrow(
      'Quibo is shutting down.'
    )
  })

  it('escalates SIGKILL and only restarts after confirming death when a killed startup child misses exit', async () => {
    let alive = true
    const forceKilled: number[] = []
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      startupProgressTimeoutMs: 2_000,
      killExitGraceMs: 1_000,
      killConfirmMs: 100,
      restartBaseDelayMs: 250,
      isProcessAlive: () => alive,
      forceKillPid: (pid) => {
        forceKilled.push(pid)
        alive = false
      }
    })
    const wedgedChild = state.children[0]
    wedgedChild.kill = vi.fn(() => true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(forceKilled).toEqual([wedgedChild.pid])
    expect(supervisor.getConnectionState().phase).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(500)
    expect(state.children).toHaveLength(2)
    wedgedChild.emit('exit', 137)
    emitRuntimeReady(state.children[1], 'inc-after-missed-exit')
    expect(supervisor.getConnectionState().phase).toBe('ready')
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('retains ownership and blocks duplicate spawn if a wedged process stays alive after SIGKILL', async () => {
    const forceKilled: number[] = []
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      startupProgressTimeoutMs: 2_000,
      killExitGraceMs: 1_000,
      killConfirmMs: 100,
      restartBaseDelayMs: 250,
      isProcessAlive: () => true,
      forceKillPid: (pid) => {
        forceKilled.push(pid)
      }
    })
    const stuckChild = state.children[0]
    stuckChild.kill = vi.fn(() => true)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(forceKilled).toEqual([stuckChild.pid])
    expect(state.children).toHaveLength(1)
    await expect(supervisor.restart()).rejects.toThrow(/still shutting down/i)
    expect(state.children).toHaveLength(1)
    stuckChild.emit('exit', 9)
    await vi.advanceTimersByTimeAsync(500)
    expect(state.children).toHaveLength(2)
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('recovers via fallback when child emits error without exit', async () => {
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      startupProgressTimeoutMs: 10_000,
      killExitGraceMs: 500,
      restartBaseDelayMs: 250,
      isProcessAlive: () => false
    })
    const brokenChild = state.children[0]
    brokenChild.kill = vi.fn(() => true)
    brokenChild.emit('error', new Error('spawn failed'))
    expect(brokenChild.kill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state.children).toHaveLength(2)
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('probes and kills a wedged backend when a trusted renderer reports a document RPC stall', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173/index.html')
    try {
      const supervisor = new BackendSupervisor(emptyStore, {
        role: 'runtime',
        stallTimeoutMs: 30_000,
        probeTimeoutMs: 500
      })
      const child = state.children[0]
      emitRuntimeReady(child, 'inc-renderer-stall')
      const listeners = state.ipcListeners.get(BACKEND_STALL_REPORT)
      expect(listeners?.size).toBe(1)
      const trustedSender = {
        id: 501,
        isDestroyed: () => false,
        getType: () => 'window',
        getURL: () => 'http://127.0.0.1:5173/index.html'
      }
      for (const listener of listeners ?? []) {
        listener({ sender: trustedSender })
      }
      await vi.advanceTimersByTimeAsync(499)
      expect(child.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(child.kill).toHaveBeenCalledTimes(1)
      await stopSupervisorWithFakeTimers(supervisor)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('does not stall-kill before readiness in runtime role, and kills after readiness', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173/index.html')
    try {
      const supervisor = new BackendSupervisor(emptyStore, {
        role: 'runtime',
        startupProgressTimeoutMs: 30_000,
        stallTimeoutMs: 1_000,
        probeTimeoutMs: 500
      })
      const child = state.children[0]
      // Trigger a liveness probe before readiness; it must expire without killing the child.
      const trustedSender = {
        id: 502,
        isDestroyed: () => false,
        getType: () => 'window',
        getURL: () => 'http://127.0.0.1:5173/index.html'
      }
      for (const listener of state.ipcListeners.get(BACKEND_STALL_REPORT) ?? []) {
        listener({ sender: trustedSender })
      }
      await vi.advanceTimersByTimeAsync(5_000)
      expect(child.kill).not.toHaveBeenCalled()

      emitRuntimeReady(child, 'inc-stall-check')
      const wedgedCall = supervisor.callControl('claudeUsage:getSummary', {})
      const rejection = expect(wedgedCall).rejects.toThrow(/disconnected/i)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(child.kill).toHaveBeenCalledTimes(1)
      await rejection
      await supervisor.stop()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('stopBackendUtilityChild explicit stop and kill escalation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('posts explicit stop and closes ownerWatch immediately, resolving on graceful exit without kill', async () => {
    const child = new state.FakeChild()
    let resolveExit!: () => void
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const events: string[] = []
    child.postMessage = vi.fn((message: unknown) => {
      events.push(`post:${JSON.stringify(message)}`)
    })
    const closeOwnerWatch = vi.fn(() => {
      events.push('closeOwnerWatch')
    })
    const control = {
      close: vi.fn(() => {
        events.push('closeControl')
      })
    }

    const stopPromise = stopBackendUtilityChild({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeChild implements UtilityProcess methods exercised by stopBackendUtilityChild.
      child: child as unknown as Electron.UtilityProcess,
      control,
      closeOwnerWatch,
      exited,
      isCurrentChild: () => true,
      deadlineMs: 5_000
    })

    expect(events).toEqual(['post:{"type":"stop"}', 'closeOwnerWatch', 'closeControl'])
    expect(child.kill).not.toHaveBeenCalled()
    resolveExit()
    await stopPromise
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('still escalates to kill when the child ignores explicit stop and control close', async () => {
    const child = new state.FakeChild()
    let resolveExit!: () => void
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    child.kill = vi.fn(() => {
      resolveExit()
      return true
    })
    const closeOwnerWatch = vi.fn()
    const control = { close: vi.fn() }
    const processKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)

    try {
      const stopPromise = stopBackendUtilityChild({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeChild implements UtilityProcess methods exercised by stopBackendUtilityChild.
        child: child as unknown as Electron.UtilityProcess,
        control,
        closeOwnerWatch,
        exited,
        isCurrentChild: () => true,
        deadlineMs: 5_000
      })

      expect(child.postMessage).toHaveBeenCalledWith({ type: 'stop' })
      expect(closeOwnerWatch).toHaveBeenCalledTimes(1)
      expect(control.close).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(child.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await stopPromise
      expect(child.kill).toHaveBeenCalledTimes(1)
      if (process.platform !== 'win32') {
        expect(processKillSpy).toHaveBeenCalledWith(child.pid, 'SIGKILL')
      } else {
        expect(processKillSpy).not.toHaveBeenCalled()
      }
    } finally {
      processKillSpy.mockRestore()
    }
  })
})
