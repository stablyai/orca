import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import { LazyPluginWorkerController } from './lazy-plugin-worker-controller'
import type * as PluginWorkerControllerModule from './plugin-worker-controller'
import type { PluginWorkerControllerOptions } from './plugin-worker-controller'
import type { PluginWorkerSpawnSpec } from './worker-supervision/plugin-worker-startup'

const controllerLifecycle = vi.hoisted(() => ({ constructed: 0, disposed: 0 }))

vi.mock('./plugin-worker-controller', async (importOriginal) => {
  const actual = await importOriginal<typeof PluginWorkerControllerModule>()
  class TrackedPluginWorkerController extends actual.PluginWorkerController {
    constructor(options: PluginWorkerControllerOptions) {
      super(options)
      controllerLifecycle.constructed += 1
    }

    override dispose(): Promise<void> {
      controllerLifecycle.disposed += 1
      return super.dispose()
    }
  }
  return { ...actual, PluginWorkerController: TrackedPluginWorkerController }
})

function makeOptions(
  overrides: Partial<PluginWorkerControllerOptions> = {}
): PluginWorkerControllerOptions {
  return {
    entryPath: '/tmp/plugin-host-entry.js',
    contentVerifier: new PluginContentVerifier(),
    capabilities: () => [],
    isCurrentApproved: () => true,
    executeHostCall: vi.fn().mockResolvedValue({ ok: true, result: undefined }),
    log: () => () => undefined,
    onStateChanged: vi.fn(),
    ...overrides
  }
}

const dummyPlugin: ValidDiscoveredPlugin = {
  pluginKey: 'samples.demo',
  rootDir: '/tmp/samples-demo',
  isDev: false,
  manifest: testPluginManifest({ id: 'demo', main: 'dist/worker.js' }),
  consentFingerprint: 'consent-fingerprint',
  contentHash: 'content-hash'
}

const dummySpec: PluginWorkerSpawnSpec = {
  pluginKey: dummyPlugin.pluginKey,
  rootDir: dummyPlugin.rootDir,
  mainEntry: 'dist/worker.js',
  grantedCapabilities: []
}

describe('LazyPluginWorkerController', () => {
  beforeEach(() => {
    controllerLifecycle.constructed = 0
    controllerLifecycle.disposed = 0
  })

  it('does not load the controller for ensure or reconcile after dispose', async () => {
    const lazy = new LazyPluginWorkerController(makeOptions())

    await lazy.dispose()

    await expect(lazy.ensure(dummyPlugin)).rejects.toThrow('plugin workers are shut down')
    await lazy.reconcile(new Map([[dummySpec.pluginKey, dummySpec]]))

    expect(controllerLifecycle.constructed).toBe(0)
  })

  it('disposes a controller whose load finishes after dispose exactly once', async () => {
    const lazy = new LazyPluginWorkerController(makeOptions())

    await Promise.allSettled([lazy.ensure(dummyPlugin), lazy.dispose()])

    expect(controllerLifecycle).toEqual({ constructed: 1, disposed: 1 })
  })

  it('clears the cached loading promise when initialization fails', async () => {
    const options = makeOptions({ maxActive: 0 })
    const lazy = new LazyPluginWorkerController(options)

    await expect(lazy.ensure(dummyPlugin)).rejects.toThrow(
      'plugin worker capacity must be a positive integer'
    )

    options.maxActive = 1
    await expect(lazy.reconcile(new Map([[dummySpec.pluginKey, dummySpec]]))).resolves.toBe(
      undefined
    )

    await lazy.dispose()
  })
})
