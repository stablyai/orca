import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  backendLossRecovery,
  createBackendProfileRecovery
} from '../startup/profile-startup/backend-profile-recovery'
import { getOrcaProfileIndexPath } from '../orca-profiles/profile-storage-paths'
import {
  ownProfileIndexInThisProcess,
  readProfileIndex,
  releaseProfileIndexInThisProcess
} from '../orca-profiles/profile-index-store'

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
  session: { defaultSession: {} },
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
    (
      child: { postMessage: (msg: unknown, ports: unknown[]) => void },
      port: unknown,
      _current: unknown,
      _role: unknown,
      _readWindowRestore: unknown,
      _failure: unknown,
      windowRestoresTerminals: boolean
    ) => {
      child.postMessage({ type: 'bootstrap', windowRestoresTerminals }, [port])
    }
  )
}))

import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { MessageChannelMain } from 'electron'
import { acceptSpeechPort, backendSpeechSpawner } from '../backend/backend-speech-worker'
import { createBackendSpeechProcesses } from './backend-speech-processes'
import { BackendSupervisor } from './backend-supervisor'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'
import {
  BACKEND_CONNECTION_CHANGED,
  BACKEND_PORT_REQUEST,
  BACKEND_STALL_REPORT
} from '#shared/backend/backend-service-contract'
import type { BrowserWindow, WebContents } from 'electron'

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

  it('never starts a replacement under old windows after a committed profile switch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'profile-switch-'))
    const actions: string[] = []
    const recovery = createBackendProfileRecovery((reason) => actions.push(reason))
    const supervisor = new BackendSupervisor(null, {
      deferRestart: recovery.deferRestart,
      role: 'runtime',
      listTrustedWindows: () => []
    })
    try {
      const original = createDefaultLocalOrcaProfile(1)
      const profiles = [original, { ...original, id: 'other' }]
      const index = getOrcaProfileIndexPath(root)
      writeFileSync(index, JSON.stringify({ activeProfileId: original.id, profiles }))
      ownProfileIndexInThisProcess(root)
      expect(readProfileIndex(index)?.activeProfileId).toBe(original.id)
      supervisor.onConnectionStateChanged(({ phase }) => {
        if (phase === 'reconnecting') {
          recovery.onLoss(supervisor, backendLossRecovery(root, original.id), true)
        }
      })
      emitRuntimeReady(state.children[0], 'old')
      state.children[0].emit('exit', 137)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.children).toHaveLength(1)
      recovery.onQuitAborted(supervisor)
      emitRuntimeReady(state.children[1], 'same-profile')
      writeFileSync(index, JSON.stringify({ activeProfileId: 'other', profiles }))
      state.children[1].emit('exit', 137)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(actions).toEqual([])
      await expect(supervisor.restart()).rejects.toThrow(/shutting down/)
      recovery.onQuitAborted(supervisor)
      expect(actions).toEqual(['profile-switch'])
      expect(state.children).toHaveLength(2)
      expect(supervisor.getConnectionState().phase).toBe('stopped')
    } finally {
      await stopSupervisorWithFakeTimers(supervisor)
      releaseProfileIndexInThisProcess()
      rmSync(root, { recursive: true, force: true })
    }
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
  const contents = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    mainFrame: frame,
    getType: () => 'window',
    getURL: () => 'http://127.0.0.1:5173/index.html'
  }) as unknown as WebContents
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

type PortRequest = { id: string; method: string; params: { senderId?: number; args: unknown[] } }

function onPortRequest(
  child: (typeof state.children)[number],
  receive: (request: PortRequest, reply: (id: string, runtimeId: string) => void) => void
): void {
  const port = child.posted[0].ports[0]
  if (!isBootstrapPort(port)) {
    throw new Error('Missing bootstrap port')
  }
  const reply = (id: string, runtimeId: string): void =>
    port.postMessage({ id, ok: true, result: null, _meta: { runtimeId } })
  port.on('message', ({ data }: { data: PortRequest }) => {
    if (data.method) {
      receive(data, reply)
    }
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
    vi.unstubAllEnvs()
    resetAppWindowRegistryForTests()
  })

  it('delivers last words before close even if the termination reply arrives first', async () => {
    const { port1, port2 } = new MessageChannelMain()
    const spawn = backendSpeechSpawner({
      async call(_method, params) {
        if (
          params &&
          typeof params === 'object' &&
          'op' in params &&
          params.op === 'start' &&
          'id' in params &&
          typeof params.id === 'number'
        ) {
          acceptSpeechPort(params.id, port1)
        }
        return 0
      }
    })
    const worker = spawn({ cpuOnly: true })
    const delivered: unknown[] = []
    worker.on('message', (value) => delivered.push(value))
    worker.on('exit', () => delivered.push('closed'))
    await worker.terminate()
    port2.postMessage('last words')
    await Promise.resolve()
    port2.close()
    expect(delivered).toEqual(['last words', 'closed'])
  })

  it('allows CPU fallback immediately but holds a new core until the old recognizer is gone', async () => {
    const start = { op: 'start', id: 1, cpuOnly: true }
    const old = createBackendSpeechProcesses(new state.FakeChild(), () => true)
    await old.handle({ ...start, cpuOnly: false })
    const speech = state.children[0]
    speech.pid = 2147483647
    speech.emit('spawn')
    speech.kill.mockImplementation(() => true)
    void old.handle({ op: 'stop', id: 1 })
    await old.handle({ ...start, id: 2 })
    expect(state.children).toHaveLength(2)
    state.children[1].emit('exit', 0)
    old.dispose()
    const next = createBackendSpeechProcesses(new state.FakeChild(), () => true)
    const replacement = next.handle(start)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.children).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    await replacement
    expect(state.children[2].posted[0].message).toBe('speech-control')
    next.dispose()
  })

  it('retries lost reads across ready cores but never changes or a third failed start', async () => {
    const supervisor = new BackendSupervisor(emptyStore, { role: 'runtime', restartBaseDelayMs: 1 })
    const signal = new AbortController().signal
    const requests: string[] = []
    const readParams: unknown[] = []
    const ready = (index: number): void => {
      const child = state.children[index]
      const port = child.posted[0].ports[0]
      if (!isBootstrapPort(port)) {
        throw new Error('Missing bootstrap port')
      }
      port.on(
        'message',
        ({ data }: { data: { id?: string; method?: string; params?: unknown } }) => {
          if (data.method) {
            requests.push(data.method)
            if (data.method === 'read') {
              readParams.push(structuredClone(data.params))
            }
            if (index === 2 && data.method === 'read') {
              port.postMessage({
                id: data.id,
                ok: true,
                result: 'saved',
                _meta: { runtimeId: 'inc-2' }
              })
            }
          }
        }
      )
      emitRuntimeReady(child, `inc-${index}`)
    }
    ready(0)
    const click = { args: [{ repoPath: '/repo', wakeWslDistro: true }] }
    const read = supervisor.readRuntimeControl('read', click, signal)
    const change = expect(supervisor.callRuntimeControl('change', {})).rejects.toThrow(
      /disconnected/
    )
    const repeatedLoss = supervisor
      .readRuntimeControl('lost', {}, signal)
      .catch(() => state.children.length)
    await vi.advanceTimersByTimeAsync(0)
    state.children[0].emit('exit', 1)
    await change
    await vi.advanceTimersToNextTimerAsync()
    ready(1)
    await vi.advanceTimersByTimeAsync(0)
    state.children[1].emit('exit', 1)
    await vi.advanceTimersToNextTimerAsync()
    ready(2)
    await expect(read).resolves.toBe('saved')
    expect(requests).toEqual(['read', 'change', 'lost', 'read', 'lost', 'read', 'lost'])
    // Only the click itself may start a stopped WSL distro.
    const repeat = { args: [{ repoPath: '/repo', wakeWslDistro: false }] }
    const asked = { args: [{ repoPath: '/repo', wakeWslDistro: true }] }
    expect(readParams).toEqual([asked, repeat, repeat])
    expect(click).toEqual(asked)

    state.children[2].emit('exit', 1)
    const failed = supervisor.readRuntimeControl('read', {}, signal).catch((error: unknown) => ({
      error,
      lastStart: state.children.at(-1)
    }))
    for (const index of [3, 4, 5]) {
      await vi.advanceTimersToNextTimerAsync()
      state.children[index].emit('exit', 1)
    }
    expect(await repeatedLoss).toBe(3)
    expect(await failed).toMatchObject({
      error: expect.objectContaining({ message: expect.stringMatching(/disconnected/) }),
      lastStart: state.children[5]
    })
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('sends a change held in an outage once and in order, and never repeats one already sent', async () => {
    const supervisor = new BackendSupervisor(emptyStore, { role: 'runtime' })
    const requests: string[] = []
    const ready = (index: number): void => {
      const child = state.children[index]
      const port = child.posted[0].ports[0]
      if (!isBootstrapPort(port)) {
        throw new Error('Missing bootstrap port')
      }
      port.on('message', ({ data }: { data: { method?: string } }) => {
        if (data.method) {
          requests.push(`${index}:${data.method}`)
        }
      })
      emitRuntimeReady(child, `inc-${index}`)
    }
    const change = (method: string) =>
      expect(
        supervisor.callRuntimeControl(method, {}, undefined, { holdUntilBack: true })
      ).rejects.toThrow(/disconnected/)
    ready(0)
    const sent = change('sent')
    await vi.advanceTimersByTimeAsync(0)
    state.children[0].emit('exit', 1)
    const first = change('first')
    await vi.advanceTimersByTimeAsync(500)
    state.children[1].emit('exit', 1)
    const second = change('second')
    await sent
    await vi.advanceTimersByTimeAsync(1_000)
    ready(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests).toEqual(['0:sent', '2:first', '2:second'])

    state.children[2].emit('exit', 1)
    await Promise.all([first, second])
    const expired = change('expired')
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(18_000)
    await expired
    await change('refused while the next core starts')
    ready(3)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests).toHaveLength(3)
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('sends a change again after a lost answer only if the core answers it from its record', async () => {
    const supervisor = new BackendSupervisor(emptyStore, { role: 'runtime' })
    const seen: string[][] = [[], []]
    const start = (index: number): void => {
      onPortRequest(state.children[index], ({ method }) => seen[index].push(method))
      emitRuntimeReady(state.children[index], `inc-${index}`)
    }
    const change = (method: string, sendAgain: boolean) =>
      supervisor.callRuntimeControl(method, {}, undefined, { holdUntilBack: true, sendAgain })
    start(0)
    const once = expect(change('once', false)).rejects.toThrow(/disconnected/)
    const recorded = expect(change('recorded', true)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(0)
    state.children[0].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(500)
    start(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([['once', 'recorded'], ['recorded']])
    await stopSupervisorWithFakeTimers(supervisor)
    await Promise.all([once, recorded])
  })

  it('restores workers without a window on replacement even if the first child died before ready', async () => {
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      restartBaseDelayMs: 250
    })
    expect(state.children[0].posted[0].message).toMatchObject({ windowRestoresTerminals: true })
    state.children[0].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(500)
    expect(state.children[1].posted[0].message).toMatchObject({ windowRestoresTerminals: false })
    emitRuntimeReady(state.children[1], 'replacement')
    await stopSupervisorWithFakeTimers(supervisor)
  })

  it('restarts a ready runtime backend at once only on the first crash, backs off on repeat or failed start, and skips quit, update, or profile stop', async () => {
    const failedStart = new BackendSupervisor(emptyStore, { role: 'runtime' })
    state.children[0].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(499)
    expect(state.children).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.children).toHaveLength(2)
    await stopSupervisorWithFakeTimers(failedStart)

    state.children.length = 0
    const supervisor = new BackendSupervisor(emptyStore, { role: 'runtime' })
    emitRuntimeReady(state.children[0], 'inc-1')
    state.children[0].emit('exit', 137)
    state.children[0].emit('exit', 137)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.children).toHaveLength(2)

    emitRuntimeReady(state.children[1], 'inc-2')
    state.children[1].emit('exit', 137)
    await vi.advanceTimersByTimeAsync(999)
    expect(state.children).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.children).toHaveLength(3)
    await stopSupervisorWithFakeTimers(supervisor)

    // Explicit restart during the 0 ms window spawns once; quit, update defer, and profile stop spawn nothing.
    for (const mode of ['race-restart', 'quit', 'update-defer', 'profile-stop'] as const) {
      state.children.length = 0
      let defer = false
      const sup = new BackendSupervisor(emptyStore, {
        role: 'runtime',
        deferRestart: () => defer
      })
      if (mode === 'update-defer' || mode === 'profile-stop') {
        sup.onConnectionStateChanged(({ phase }) => {
          if (phase === 'reconnecting') {
            if (mode === 'update-defer') {
              defer = true
            } else {
              void sup.stop()
            }
          }
        })
      }
      emitRuntimeReady(state.children[0], 'inc-ready')
      state.children[0].emit('exit', 137)
      if (mode === 'quit') {
        await stopSupervisorWithFakeTimers(sup)
      } else if (mode === 'race-restart') {
        const raced = sup.restart()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(state.children).toHaveLength(2)
        emitRuntimeReady(state.children[1], 'inc-raced')
        await raced
        await stopSupervisorWithFakeTimers(sup)
        continue
      }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(state.children).toHaveLength(1)
      await stopSupervisorWithFakeTimers(sup)
    }
  })

  it('keeps backing off across crashes even when a window requests a port during recovery', async () => {
    const win = createFakeTrustedWindow(202)
    const supervisor = new BackendSupervisor(emptyStore, {
      role: 'runtime',
      restartBaseDelayMs: 250,
      maxRestartsInWindow: 3,
      listTrustedWindows: () => [win.contents]
    })

    // A crash older than 5 minutes expires and does not count toward the recent failure count.
    emitRuntimeReady(state.children[0], 'inc-old')
    state.children[0].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(0)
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

    await vi.advanceTimersByTimeAsync(0)
    expect(state.children).toHaveLength(3)

    state.children[2].emit('exit', 1)
    await vi.advanceTimersByTimeAsync(999)
    expect(state.children).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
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
    const sender = win.contents
    const token = crypto.randomUUID()
    vi.stubEnv('ELECTRON_RENDERER_URL', sender.getURL())
    const window = Object.assign(new EventEmitter(), {
      id: 1,
      webContents: sender,
      isDestroyed: () => false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the registered sender identity is used here.
    registerAppWindow(window as unknown as BrowserWindow, { kind: 'main', restore: 'none' })
    const request = expect(
      state.ipcHandlers.get(BACKEND_PORT_REQUEST)!({ sender, senderFrame: sender.mainFrame }, token)
    ).rejects.toThrow(/disconnected/)
    expect(state.children).toHaveLength(4)
    await expect(supervisor.callRuntimeControl('runtime-call.dispatch', {})).rejects.toThrow(
      /disconnected/
    )
    await expect(supervisor.callControl('claudeUsage:getSummary', {})).rejects.toThrow(
      /disconnected/
    )
    for (const [index, delay] of [2000, 4000, 8000, 10000, 10000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(state.children).toHaveLength(4 + index)
      await vi.advanceTimersByTimeAsync(1)
      expect(supervisor.getConnectionState().unavailable).toBe(true)
      const child = state.children[4 + index]
      emitRuntimeReady(child, 'recovered')
      expect(supervisor.getConnectionState().unavailable).toBe(false)
      child.emit('exit', 1)
    }
    await request

    const restartPromise = supervisor.restart()
    expect(state.children).toHaveLength(10)
    emitRuntimeReady(state.children[9], 'inc-recovered')
    await expect(restartPromise).resolves.toBeUndefined()
    expect(supervisor.getConnectionState().incarnation).toBe('inc-recovered')
    state.children[9].emit('exit', 1)
    await stopSupervisorWithFakeTimers(supervisor)
    expect(state.children).toHaveLength(10)
    await expect(supervisor.callControl('claudeUsage:getSummary', {})).rejects.toThrow(
      'Orca is shutting down.'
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
