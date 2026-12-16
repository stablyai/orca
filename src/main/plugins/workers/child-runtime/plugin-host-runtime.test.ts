import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPluginWorkerRuntime } from './plugin-host-runtime'
import {
  PLUGIN_WORKER_SHUTDOWN_GRACE_MS,
  WORKER_EVENTS
} from '../../../../shared/plugins/workers/plugin-host-protocol'
import { pluginEvent } from '../../../../shared/plugins/frames/plugin-protocol'

function initRuntime(pluginModule: { default: () => unknown; deactivate: () => unknown }) {
  const exit = vi.fn()
  const runtime = createPluginWorkerRuntime({
    send: () => {},
    importModule: async () => pluginModule,
    exit
  })
  const init = runtime.handleMessage(
    pluginEvent(WORKER_EVENTS.init, {
      pluginId: 'test.plugin',
      pluginRoot: '/plugin',
      mainEntry: 'index.js',
      grantedCapabilities: []
    })
  )
  return { runtime, exit, init }
}

async function activatedRuntime(deactivate: () => unknown) {
  const { runtime, exit, init } = initRuntime({ default: () => {}, deactivate })
  await init
  return { runtime, exit }
}

describe('plugin worker runtime shutdown', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('exits only after an async deactivate finishes, and deactivates once', async () => {
    vi.useFakeTimers()
    let finishDeactivate = (): void => {}
    const deactivate = vi.fn(
      () =>
        new Promise<void>((settle) => {
          finishDeactivate = settle
        })
    )
    const { runtime, exit } = await activatedRuntime(deactivate)

    const shutdown = runtime.shutdown()
    // The disconnect path can call shutdown while a parent-requested shutdown is still running.
    await runtime.shutdown()
    // Just short of the grace: exit must be waiting on deactivate, not on the timeout.
    await vi.advanceTimersByTimeAsync(PLUGIN_WORKER_SHUTDOWN_GRACE_MS - 1)
    expect(deactivate).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()

    finishDeactivate()
    await shutdown
    expect(deactivate).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('does not run deactivate alongside an activation the parent died during', async () => {
    const activate = vi.fn(() => new Promise(() => {}))
    const deactivate = vi.fn()
    const { runtime, exit } = initRuntime({ default: activate, deactivate })
    await vi.waitFor(() => expect(activate).toHaveBeenCalled())

    await runtime.shutdown()
    expect(deactivate).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('exits after the shutdown grace when deactivate never settles', async () => {
    vi.useFakeTimers()
    const { runtime, exit } = await activatedRuntime(() => new Promise(() => {}))

    const shutdown = runtime.shutdown()
    await vi.advanceTimersByTimeAsync(PLUGIN_WORKER_SHUTDOWN_GRACE_MS - 1)
    expect(exit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await shutdown
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })
})
