import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  pluginEvent,
  pluginResult,
  type PluginEnvelope
} from '../../../../shared/plugins/frames/plugin-protocol'
import {
  pluginWorkerFatal,
  WORKER_EVENTS
} from '../../../../shared/plugins/workers/plugin-host-protocol'
import { startPluginWorker } from './plugin-host-process'

class FakeWorkerProcess extends EventEmitter {
  connected = true
  stdout = new PassThrough()
  stderr = new PassThrough()
  sent: PluginEnvelope[] = []
  kill = vi.fn(() => true)
  send(message: PluginEnvelope): boolean {
    this.sent.push(message)
    return true
  }
}

const fakeWorker = vi.hoisted(() => {
  const ref: { current: FakeWorkerProcess | null } = { current: null }
  return ref
})

vi.mock('node:child_process', () => ({
  fork: () => {
    fakeWorker.current = new FakeWorkerProcess()
    return fakeWorker.current
  }
}))

async function startReadyWorker() {
  const lines: string[] = []
  const started = startPluginWorker({
    pluginId: 'test.plugin',
    rootDir: '/plugins/test.plugin',
    mainEntry: 'worker.js',
    entryPath: '/app/plugin-host-entry.js',
    grantedCapabilities: [],
    executeHostCall: async () => ({ ok: true, value: null }),
    log: (_level, line) => lines.push(line)
  })
  const child = fakeWorker.current
  if (!child) {
    throw new Error('startPluginWorker did not fork')
  }
  child.emit('message', pluginEvent(WORKER_EVENTS.ready, { commands: [] }))
  const handle = await started
  const deliveries = () =>
    child.sent.flatMap((message) => (message.kind === 'req' ? [message] : []))
  return { handle, child, lines, deliveries }
}

describe('startPluginWorker event delivery', () => {
  it('holds a burst past the in-flight window and sends it in order as acks arrive', async () => {
    const { handle, child, deliveries } = await startReadyWorker()
    // IPC acks arrive on a later turn, so a synchronous burst is fully sent before any can land.
    for (let index = 0; index < 300; index++) {
      handle.deliverEvent('agent.status.changed', index)
    }
    for (let acked = 0; acked < deliveries().length; acked++) {
      child.emit('message', pluginResult(deliveries()[acked].id, null))
    }

    expect(child.kill).not.toHaveBeenCalled()
    expect(deliveries().map((request) => request.params)).toEqual(
      Array.from({ length: 300 }, (_, index) => ({ event: 'agent.status.changed', payload: index }))
    )
    expect(handle.inFlightCount()).toBe(0)
  })

  it('drops queued events once dispose starts, so none runs after shutdown', async () => {
    const { handle, child, deliveries } = await startReadyWorker()
    // Fill the in-flight window and leave the rest queued.
    for (let index = 0; index < 100; index++) {
      handle.deliverEvent('agent.status.changed', index)
    }
    const sentBeforeDispose = child.sent.length
    const disposing = handle.dispose()

    // An in-flight ack after shutdown began must not promote a queued event.
    child.emit('message', pluginResult(deliveries()[0].id, null))
    child.emit('exit', 0)
    await disposing

    const after = child.sent.slice(sentBeforeDispose)
    expect(after.some((message) => message.kind === 'req')).toBe(false)
    expect(
      after.some((message) => message.kind === 'evt' && message.event === WORKER_EVENTS.shutdown)
    ).toBe(true)
  })

  it('kills a worker whose unacknowledged backlog passes the queue bound', async () => {
    const { handle, child, lines } = await startReadyWorker()
    for (let index = 0; index < 2_000; index++) {
      handle.deliverEvent('agent.status.changed', index)
    }

    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(lines).toContain('[plugin:test.plugin] exceeded the pending event limit')
  })
})

describe('startPluginWorker whenIdle', () => {
  it('resolves only once every accepted request and event is settled', async () => {
    const { handle, child, deliveries } = await startReadyWorker()
    const command = handle.invokeCommand('demo.run')
    for (let index = 0; index < 65; index++) {
      handle.deliverEvent('agent.status.changed', index)
    }
    let idle = false
    const whenIdle = handle.whenIdle().then(() => (idle = true))
    // The 65th event is queued until an ack frees its slot.
    for (let acked = 0; acked < 65; acked++) {
      child.emit('message', pluginResult(deliveries()[acked].id, null))
    }
    await command
    expect(idle).toBe(false)
    child.emit('message', pluginResult(deliveries()[65].id, null))
    await whenIdle
    expect(handle.inFlightCount()).toBe(0)
  })

  it('resolves when the last request is cancelled or the worker exits', async () => {
    const { handle, child } = await startReadyWorker()
    const cancel = new AbortController()
    const request = handle.requestFromPanel({
      name: 'load',
      input: null,
      panel: { id: 'panel', surface: 'panel', contributionId: 'main' },
      timeoutMs: 60_000,
      signal: cancel.signal
    })
    const cancelled = handle.whenIdle()
    cancel.abort()
    await expect(request).rejects.toThrow('was cancelled')
    await cancelled

    const command = handle.invokeCommand('demo.run')
    const exited = handle.whenIdle()
    child.emit('exit', 1)
    await expect(command).rejects.toThrow('worker exited before responding')
    await exited
  })
})

describe('startPluginWorker fatal errors', () => {
  it('logs the error a ready worker reports before it dies', async () => {
    const { child, lines } = await startReadyWorker()
    child.emit('message', pluginWorkerFatal('Error: crashprobe boom\n    at worker.js:1:1'))

    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(lines).toContain(
      '[plugin:test.plugin] worker crashed: Error: crashprobe boom\n    at worker.js:1:1'
    )
  })
})
