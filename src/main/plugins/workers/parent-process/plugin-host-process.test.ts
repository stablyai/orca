import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  pluginEvent,
  pluginResult,
  type PluginEnvelope
} from '../../../../shared/plugins/frames/plugin-protocol'
import { WORKER_EVENTS } from '../../../../shared/plugins/workers/plugin-host-protocol'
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

  it('kills a worker whose unacknowledged backlog passes the queue bound', async () => {
    const { handle, child, lines } = await startReadyWorker()
    for (let index = 0; index < 2_000; index++) {
      handle.deliverEvent('agent.status.changed', index)
    }

    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(lines).toContain('[plugin:test.plugin] exceeded the pending event limit')
  })
})
