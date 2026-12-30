import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginWorkerManager } from './plugin-worker-manager'
import { PluginWorkerRefusedError } from './worker-supervision/plugin-worker-refused-error'
import type { PluginWorkerSpawnSpec } from './worker-supervision/plugin-worker-startup'
import { PLUGIN_CHAT_APPS_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'
import {
  PLUGIN_WORKER_IDLE_REAP_MS,
  PLUGIN_WORKER_REAP_INTERVAL_MS
} from '#shared/plugins/workers/plugin-host-protocol'

type FakeWorker = {
  closeLimits: (number | undefined)[]
  crash: () => void
  finishClosing: () => void
}

const ORDINARY: PluginWorkerSpawnSpec = {
  pluginKey: 'samples.chat',
  rootDir: '/plugins/samples.chat',
  mainEntry: 'worker.js',
  grantedCapabilities: []
}
const CONNECTION: PluginWorkerSpawnSpec = { ...ORDINARY, keepWarm: true, holdsConnection: true }

function createManager(onStart: (worker: FakeWorker) => void = () => undefined) {
  const started: FakeWorker[] = []
  const stopped: string[] = []
  const manager = new PluginWorkerManager({
    entryPath: '',
    executeHostCall: async () => ({ ok: true, value: null }),
    log: () => () => undefined,
    onWorkerStateChange: () => undefined,
    onWorkerStopped: (pluginKey) => void stopped.push(pluginKey),
    workerFactory: async () => {
      const exits: ((code: number | null) => void)[] = []
      const closed = Promise.withResolvers<void>()
      const worker: FakeWorker = {
        closeLimits: [],
        crash: () => exits.forEach((exit) => exit(1)),
        finishClosing: closed.resolve
      }
      started.push(worker)
      onStart(worker)
      return {
        commands: [],
        invokeCommand: async () => null,
        deliverEvent: () => undefined,
        requestFromPanel: async () => null,
        runHook: async () => null,
        notifyDataChanged: () => undefined,
        lastActivityAt: () => Date.now(),
        inFlightCount: () => 0,
        dispose: (closeWithinMs) => {
          worker.closeLimits.push(closeWithinMs)
          return closed.promise
        },
        kill: () => undefined,
        onExit: (exit) => exits.push(exit)
      }
    }
  })
  return { manager, started, stopped }
}

const crashSoonAfterStart = (worker: FakeWorker): void => void setTimeout(worker.crash, 100)

describe('PluginWorkerManager', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('gives up on an ordinary plugin that keeps crashing', async () => {
    const { manager, started } = createManager(crashSoonAfterStart)
    await manager.ensureActive(ORDINARY)
    await vi.advanceTimersByTimeAsync(60 * 60_000)

    expect(started).toHaveLength(4)
    expect(manager.runState(ORDINARY.pluginKey)).toBe('errored')
  })

  // Giving up would leave a chat unanswered for good; retrying without pauses would be a storm.
  it('never gives up on a plugin that holds a connection, with pauses up to five minutes', async () => {
    const { manager, started } = createManager(crashSoonAfterStart)
    await manager.ensureActive(CONNECTION)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(started).toHaveLength(4)

    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(started).toHaveLength(16)
    expect(manager.runState(CONNECTION.pluginKey)).toBe('restarting')
    await expect(manager.ensureActive(CONNECTION)).rejects.toThrow('is restarting')
    expect(started).toHaveLength(16)
  })

  // A stopped worker holds nothing it was sent, so its listeners must hear of every stop.
  it('reports a worker that crashed, was reaped after idling, or was stopped', async () => {
    const { manager, started, stopped } = createManager()
    await manager.ensureActive(ORDINARY)
    started[0]!.crash()
    expect(stopped).toEqual([ORDINARY.pluginKey])

    await vi.advanceTimersByTimeAsync(60_000)
    expect(started).toHaveLength(2)
    // Sweeps at the reaper's own interval: a longer gap counts as sleep, not idleness.
    for (let at = Date.now(); at <= Date.now() + 2 * PLUGIN_WORKER_IDLE_REAP_MS;) {
      at += PLUGIN_WORKER_REAP_INTERVAL_MS
      manager.reapIdle(at)
    }
    expect(stopped).toEqual([ORDINARY.pluginKey, ORDINARY.pluginKey])

    await manager.ensureActive(ORDINARY)
    started[2]!.finishClosing()
    await manager.deactivate(ORDINARY.pluginKey)
    expect(stopped).toEqual([ORDINARY.pluginKey, ORDINARY.pluginKey, ORDINARY.pluginKey])
  })

  // Two connected workers of one plugin would answer every message twice.
  it('starts the updated plugin only after the connection holder it replaces is gone', async () => {
    const { manager, started } = createManager()
    await manager.ensureActive(CONNECTION)
    const stopping = manager.deactivate(CONNECTION.pluginKey)
    const updated = manager.ensureActive({ ...CONNECTION, rootDir: '/plugins/samples.chat-2' })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(started).toHaveLength(1)

    started[0]!.finishClosing()
    await Promise.all([stopping, updated])
    expect(started).toHaveLength(2)
  })

  // Changed files must stay visible as an error, not loop behind "Restarting".
  it('stops at once and keeps the reason when Orca refuses the files of a connection holder', async () => {
    const { manager, started } = createManager()
    const verifyBeforeSpawn = vi.fn(async () => {
      throw new PluginWorkerRefusedError('failed integrity verification')
    })
    const admission = { assertApproved: () => undefined, verifyBeforeSpawn }
    await expect(manager.ensureActive(CONNECTION, admission)).rejects.toThrow('integrity')
    await vi.advanceTimersByTimeAsync(60 * 60_000)

    expect(started).toHaveLength(0)
    expect(verifyBeforeSpawn).toHaveBeenCalledTimes(1)
    expect(manager.runState(CONNECTION.pluginKey)).toBe('errored')
    await expect(manager.ensureActive(CONNECTION, admission)).rejects.toThrow('integrity')
  })

  it('checks a connection holder that only starts at a later try before it runs', async () => {
    const { manager, started } = createManager()
    let tries = 0
    const verifyBeforeSpawn = async () => {
      tries += 1
      if (tries === 1) {
        throw new Error('spawn failed')
      }
    }
    const checkReady = () => {
      throw new PluginWorkerRefusedError('registered undeclared command')
    }
    const admission = { assertApproved: () => undefined, verifyBeforeSpawn, checkReady }
    await expect(manager.ensureActive(CONNECTION, admission)).rejects.toThrow('is restarting')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(started).toHaveLength(1)
    expect(manager.runningHandle(CONNECTION.pluginKey)).toBeNull()

    started[0]!.finishClosing()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(started).toHaveLength(1)
    expect(manager.refusal(CONNECTION.pluginKey)).toBe('registered undeclared command')
  })

  // A Windows update leaves after four seconds; a worker still closing locks the app's files.
  it('keeps to the short limit for a worker that became ready while quitting', async () => {
    let quitting: Promise<void> | undefined
    const { manager, started } = createManager((worker) => {
      quitting = manager.disposeAll(2_000)
      worker.finishClosing()
    })
    await expect(manager.ensureActive(CONNECTION)).rejects.toThrow('cancelled')
    await quitting
    expect(started[0]!.closeLimits).toEqual([2_000])
  })

  it('treats a chat app plugin like any other while the developer switch is off', async () => {
    const specOf = async (on: boolean, contributes: object) => {
      vi.resetModules()
      vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', on ? 'main' : 'off')
      const { testPluginManifest } = await import('../plugin-service.test-fixture')
      const { buildPluginWorkerSpawnSpec } =
        await import('./worker-admission/plugin-worker-spawn-spec')
      return buildPluginWorkerSpawnSpec(
        {
          pluginKey: 'samples.chat',
          rootDir: '/plugins/samples.chat',
          isDev: false,
          manifest: testPluginManifest({
            id: 'chat',
            main: 'worker.js',
            engines: { orca: `>=${PLUGIN_CHAT_APPS_SINCE}` },
            contributes
          }),
          contentHash: 'hash',
          consentFingerprint: 'consent'
        },
        []
      )
    }
    const chatApps = [{ id: 'chat', name: 'Chat', chatApi: 'trial-2' }]

    await expect(specOf(false, { chatApps })).rejects.toThrow('chatApps')
    expect(await specOf(false, {})).not.toHaveProperty('holdsConnection')
    expect(await specOf(true, {})).not.toHaveProperty('holdsConnection')
    expect(await specOf(true, { chatApps })).toMatchObject({
      keepWarm: true,
      holdsConnection: true
    })
  })
})
