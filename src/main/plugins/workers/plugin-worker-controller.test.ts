import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import type { PluginWorkerHandle } from './parent-process/plugin-host-process-types'
import { PluginWorkerController } from './plugin-worker-controller'
import { buildPluginWorkerSpawnSpec } from './worker-admission/plugin-worker-spawn-spec'

const roots: string[] = []

function plugin(revision: string): ValidDiscoveredPlugin {
  const rootDir = mkdtempSync(join(tmpdir(), 'plugin-drain-'))
  roots.push(rootDir)
  writeFileSync(join(rootDir, 'worker.js'), '')
  return {
    pluginKey: 'samples.demo',
    rootDir,
    isDev: true,
    devRevision: revision,
    manifest: testPluginManifest({ id: 'demo', main: 'worker.js' }),
    consentFingerprint: 'consent-fingerprint',
    contentHash: null
  }
}

type FakeWorker = PluginWorkerHandle & { busy: number; disposed: boolean }

function worker(): FakeWorker {
  const handle: FakeWorker = {
    busy: 0,
    disposed: false,
    commands: [],
    invokeCommand: async () => undefined,
    deliverEvent: () => undefined,
    requestFromPanel: async () => undefined,
    runHook: async () => undefined,
    notifyDataChanged: () => undefined,
    lastActivityAt: () => 0,
    inFlightCount: () => handle.busy,
    dispose: async () => {
      handle.disposed = true
    },
    kill: () => undefined,
    onExit: () => undefined
  }
  return handle
}

async function running(old: FakeWorker): Promise<PluginWorkerController> {
  const handles = [old, worker()]
  const workers = new PluginWorkerController({
    entryPath: '',
    workerFactory: async () => handles.shift() ?? worker(),
    contentVerifier: new PluginContentVerifier(),
    capabilities: () => [],
    isCurrentApproved: () => true,
    executeHostCall: vi.fn(),
    log: () => () => undefined,
    onStateChanged: () => undefined
  })
  await workers.ensure(plugin('1'))
  return workers
}

function update(workers: PluginWorkerController): Promise<void> {
  const next = plugin('2')
  return workers.reconcile(
    new Map([[next.pluginKey, buildPluginWorkerSpawnSpec(next, [])]]),
    () => next
  )
}

afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('PluginWorkerController.reconcile', () => {
  it('lets an updated worker finish its requests before it stops', async () => {
    const old = worker()
    const workers = await running(old)
    old.busy = 1
    vi.useFakeTimers()
    const updating = update(workers)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(old.disposed).toBe(false)
    old.busy = 0
    await vi.advanceTimersByTimeAsync(1000)
    await updating
    expect(old.disposed).toBe(true)
  })

  it('gives up waiting after five minutes', async () => {
    const old = worker()
    const workers = await running(old)
    old.busy = 1
    vi.useFakeTimers()
    const updating = update(workers)
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000)
    await updating
    expect(old.disposed).toBe(true)
  })

  it('stops a busy worker at once when it is no longer approved', async () => {
    const old = worker()
    const workers = await running(old)
    old.busy = 1
    await workers.reconcile(new Map(), () => null)
    expect(old.disposed).toBe(true)
  })
})
