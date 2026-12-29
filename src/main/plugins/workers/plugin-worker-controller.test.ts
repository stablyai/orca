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

type FakeWorker = PluginWorkerHandle & { disposed: boolean; finish: () => void }

function worker(busy = false): FakeWorker {
  const idle = Promise.withResolvers<void>()
  let inFlight = busy ? 1 : 0
  const finish = (): void => {
    inFlight = 0
    idle.resolve()
  }
  if (!busy) {
    finish()
  }
  const handle: FakeWorker = {
    disposed: false,
    finish,
    commands: [],
    invokeCommand: async () => undefined,
    deliverEvent: () => undefined,
    requestFromPanel: async () => undefined,
    runHook: async () => undefined,
    notifyDataChanged: () => undefined,
    lastActivityAt: () => 0,
    inFlightCount: () => inFlight,
    whenIdle: () => idle.promise,
    dispose: async () => {
      handle.disposed = true
    },
    kill: () => undefined,
    onExit: () => undefined
  }
  return handle
}

/** Starts the first worker as revision 1; one slot, so a replacement cannot wait for the old one's. */
async function running(...handles: (FakeWorker | 'hangs')[]): Promise<PluginWorkerController> {
  const workers = new PluginWorkerController({
    entryPath: '',
    maxActive: 1,
    workerFactory: async ({ signal }) => {
      const next = handles.shift() ?? worker()
      if (next !== 'hangs') {
        return next
      }
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      )
    },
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

function update(workers: PluginWorkerController, next = plugin('2')): Promise<void> {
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
  it('serves from the new worker at once while the old one finishes what it took', async () => {
    const [old, fresh] = [worker(true), worker(true)]
    const workers = await running(old, fresh)
    const next = plugin('2')
    await update(workers, next)
    await expect(workers.ensure(next)).resolves.toBe(fresh)
    expect(old.disposed).toBe(false)
    old.finish()
    await vi.waitFor(() => expect(old.disposed).toBe(true))
    expect(fresh.disposed).toBe(false)
    expect(workers.runningHandle(next.pluginKey)).toBe(fresh)
  })

  it('keeps the accepted work when a request starts the new worker before the refresh does', async () => {
    const [old, fresh] = [worker(true), worker()]
    const workers = await running(old, fresh)
    const next = plugin('2')
    await expect(workers.ensure(next)).resolves.toBe(fresh)
    await update(workers, next)
    expect(old.disposed).toBe(false)
    expect(fresh.disposed).toBe(false)
  })

  it('stops an old worker that is still busy after five minutes', async () => {
    const old = worker(true)
    const workers = await running(old)
    vi.useFakeTimers()
    const updated = update(workers)
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1000)
    await updated
    expect(old.disposed).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(old.disposed).toBe(true)
  })

  it('does not wait for a slow replacement, so a revocation still stops the old worker', async () => {
    const old = worker(true)
    const workers = await running(old, 'hangs')
    await update(workers)
    await workers.reconcile(new Map())
    expect(old.disposed).toBe(true)
  })

  it('keeps the drain when the next update lands while the replacement is starting', async () => {
    const old = worker(true)
    const workers = await running(old)
    await update(workers)
    await update(workers, plugin('3'))
    await vi.waitFor(() => expect(workers.runningHandle('samples.demo')).not.toBeNull())
    expect(old.disposed).toBe(false)
  })

  it('returns once the replacement can be cancelled', async () => {
    const workers = await running(worker(true), 'hangs')
    await update(workers)
    expect(workers.state('samples.demo').state).toBe('running')
    await workers.deactivate('samples.demo')
    expect(workers.state('samples.demo').state).toBe('inactive')
  })

  it.each([
    ['its approval is gone', (workers: PluginWorkerController) => workers.reconcile(new Map())],
    ['it is removed', (workers: PluginWorkerController) => workers.deactivate('samples.demo')],
    ['Orca quits', (workers: PluginWorkerController) => workers.dispose()]
  ])('stops the old and the new worker at once when %s', async (_case, stop) => {
    const [old, fresh] = [worker(true), worker(true)]
    const workers = await running(old, fresh)
    const next = plugin('2')
    await update(workers, next)
    await workers.ensure(next)
    await stop(workers)
    expect([old.disposed, fresh.disposed]).toEqual([true, true])
  })
})
