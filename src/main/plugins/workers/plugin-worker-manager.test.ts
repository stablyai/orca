import { describe, expect, it, vi } from 'vitest'
import type { PluginWorkerHandle } from './parent-process/plugin-host-process-types'
import { PluginWorkerManager } from './plugin-worker-manager'
import type { PluginWorkerFactory } from './worker-supervision/plugin-worker-startup'

const spec = {
  pluginKey: 'samples.demo',
  rootDir: '/plugins/samples.demo',
  mainEntry: 'worker.js',
  grantedCapabilities: []
}

const handle: PluginWorkerHandle = {
  commands: [],
  invokeCommand: async () => undefined,
  taskSources: [],
  invokeTaskSource: async () => undefined,
  deliverEvent: () => undefined,
  requestFromPanel: async () => undefined,
  runHook: async () => undefined,
  notifyDataChanged: () => undefined,
  lastActivityAt: () => 0,
  inFlightCount: () => 0,
  dispose: async () => undefined,
  kill: () => undefined,
  onExit: () => undefined
}

describe('PluginWorkerManager.ensureActive', () => {
  it('starts a fresh activation instead of joining one that is being cancelled', async () => {
    let releaseCancelled!: () => void
    const cancelledSettles = new Promise<void>((resolve) => (releaseCancelled = resolve))
    let starts = 0
    const workerFactory = vi.fn<PluginWorkerFactory>(async (options) => {
      if (++starts > 1) {
        return handle
      }
      await new Promise<void>((resolve) =>
        options.signal.addEventListener('abort', () => resolve(), { once: true })
      )
      await cancelledSettles
      throw new Error('aborted')
    })
    const manager = new PluginWorkerManager({
      entryPath: '',
      workerFactory,
      executeHostCall: vi.fn(),
      log: () => () => undefined,
      onWorkerStateChange: () => undefined
    })

    const first = manager.ensureActive(spec)
    const firstSettled = first.catch(() => undefined)
    await vi.waitFor(() => expect(workerFactory).toHaveBeenCalledTimes(1))
    const stopped = manager.deactivate(spec.pluginKey)
    const second = manager.ensureActive(spec)
    releaseCancelled()
    await Promise.all([stopped, firstSettled])

    await expect(first).rejects.toThrow('plugin worker activation was cancelled')
    await expect(second).resolves.toBe(handle)
    await manager.disposeAll()
  })
})
