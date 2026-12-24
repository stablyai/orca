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
      handle.deliverEvent('agent.status.changed', index, () => true)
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

  it('skips a revoked notice without blocking the next authorized event', async () => {
    const { handle, child, deliveries } = await startReadyWorker()
    for (let index = 0; index < 100; index++) {
      handle.deliverEvent('agent.status.changed', index, () => true)
    }
    let approved = true
    const notice = handle.deliverEvent('agent.history.changed', {}, () => approved)
    handle.deliverEvent('agent.status.changed', 'next', () => true)
    approved = false
    expect(notice).toBe('queued')

    for (let index = 0; index < deliveries().length; index++) {
      child.emit('message', pluginResult(deliveries()[index].id, null))
    }
    expect(
      deliveries()
        .slice(100)
        .map((request) => request.params)
    ).toEqual([{ event: 'agent.status.changed', payload: 'next' }])
    expect(handle.inFlightCount()).toBe(0)
  })

  it('drops queued events once dispose starts, so none runs after shutdown', async () => {
    const { handle, child, deliveries } = await startReadyWorker()
    // Fill the in-flight window and leave the rest queued.
    for (let index = 0; index < 100; index++) {
      handle.deliverEvent('agent.status.changed', index, () => true)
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
      handle.deliverEvent('agent.status.changed', index, () => true)
    }

    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(lines).toContain('[plugin:test.plugin] exceeded the pending event limit')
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
