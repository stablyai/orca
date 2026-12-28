import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  pluginEvent,
  pluginRequest,
  pluginResult,
  type PluginEnvelope
} from '../../../../shared/plugins/frames/plugin-protocol'
import { WORKER_EVENTS } from '../../../../shared/plugins/workers/plugin-host-protocol'
import { startPluginWorker } from './plugin-host-process'

class FakeWorkerProcess extends EventEmitter {
  // Above any real pid, so ending its process group reaches nothing.
  pid = 2 ** 31 - 2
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

const endedTrees = vi.hoisted((): { killedBefore: number }[] => [])
vi.mock('../../../pty/process-retirement/windows-process-tree-kill', () => ({
  terminateWindowsProcessTree: async () => {
    endedTrees.push({ killedBefore: fakeWorker.current?.kill.mock.calls.length ?? -1 })
    return true
  }
}))

vi.mock('node:child_process', () => ({
  fork: () => {
    fakeWorker.current = new FakeWorkerProcess()
    return fakeWorker.current
  }
}))

async function startReadyWorker(
  holdsConnection = false,
  onHostCall: (method: string) => void = () => undefined
) {
  const lines: string[] = []
  const started = startPluginWorker({
    pluginId: 'test.plugin',
    rootDir: '/plugins/test.plugin',
    mainEntry: 'worker.js',
    entryPath: '/app/plugin-host-entry.js',
    grantedCapabilities: [],
    holdsConnection,
    executeHostCall: async (method) => {
      onHostCall(method)
      return { ok: true, value: null }
    },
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

  // A Windows update restart allows 4 s; a worker still closing then locks the app's files.
  it('shortens a close that is already under way', async () => {
    const { handle, child } = await startReadyWorker(true)
    vi.useFakeTimers()
    try {
      const closing = handle.dispose()
      await vi.advanceTimersByTimeAsync(1_000)
      const shortened = handle.dispose(2_000)
      await vi.advanceTimersByTimeAsync(1_990)
      expect(child.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(20)
      expect(child.kill).toHaveBeenCalledWith('SIGKILL')
      child.emit('exit', null)
      await Promise.all([closing, shortened])
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a connection holder five seconds to close', async () => {
    const { handle, child } = await startReadyWorker(true)
    vi.useFakeTimers()
    try {
      const closing = handle.dispose()
      await vi.advanceTimersByTimeAsync(4_990)
      expect(child.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(20)
      expect(child.kill).toHaveBeenCalledWith('SIGKILL')
      child.emit('exit', null)
      await closing
    } finally {
      vi.useRealTimers()
    }
  })

  // Windows finds children only through a living parent; one left behind keeps the chat connected.
  it.each(['disconnect', 'kill'] as const)(
    'ends the children of a connection holder first on Windows (%s)',
    async (way) => {
      const { handle, child } = await startReadyWorker(true)
      endedTrees.length = 0
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      try {
        if (way === 'kill') {
          handle.kill()
        } else {
          child.emit('disconnect')
        }
        await vi.waitFor(() => expect(child.kill).toHaveBeenCalledTimes(1))
        expect(endedTrees).toEqual([{ killedBefore: 0 }])
      } finally {
        platform.mockRestore()
      }
    }
  )

  // Otherwise an update during startup could run two connected workers of one plugin.
  it('reports a cancelled start only once the connection holder is gone', async () => {
    const abort = new AbortController()
    let settled = false
    const cancelled = startPluginWorker({
      pluginId: 'test.plugin',
      rootDir: '/plugins/test.plugin',
      mainEntry: 'worker.js',
      entryPath: '/app/plugin-host-entry.js',
      grantedCapabilities: [],
      holdsConnection: true,
      executeHostCall: async () => ({ ok: true, value: null }),
      log: () => undefined,
      signal: abort.signal
    }).catch(() => {
      settled = true
    })
    abort.abort()
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)

    fakeWorker.current?.emit('exit', null)
    await cancelled
    expect(settled).toBe(true)
  })

  // Both would run, and the answer to one would be taken for the other's.
  it('runs a second call with the id of an open one not at all', async () => {
    const calls: string[] = []
    const { child } = await startReadyWorker(false, (method) => calls.push(method))
    child.emit('message', pluginRequest(5, 'storage.get'))
    child.emit('message', pluginRequest(5, 'storage.set'))
    await new Promise((resolve) => setImmediate(resolve))
    child.emit('message', pluginRequest(5, 'storage.keys'))
    expect(calls).toEqual(['storage.get', 'storage.keys'])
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
