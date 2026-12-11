import { EventEmitter, once } from 'node:events'
import { spawnProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import type { WorkerRequestTransport } from '../../worker-threads/worker-thread-transport'
import { createUsageScanWorkerTransport } from './usage-scan-worker-cache-cleanup'

// Spawns and kills a real node child; a cold process start can exceed the default under load.
it(
  'kills helper processes the worker still owns when the worker is terminated',
  { timeout: 10_000 },
  async () => {
    const child = spawnProcess({
      program: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      stdio: 'ignore'
    })
    const exited = once(child, 'exit')
    const events = new EventEmitter()
    const worker: WorkerRequestTransport & { threadId: number } = {
      threadId: 7,
      on: (...args) => events.on(...args),
      off: (...args) => events.off(...args),
      removeAllListeners: () => events.removeAllListeners(),
      unref: () => {},
      postMessage: () => {},
      terminate: async () => 0
    }
    const transport = createUsageScanWorkerTransport(() => worker)
    events.emit('message', { ownedChildPid: child.pid, owned: true })
    // The scheduler strips listeners before terminating; ownership must survive that.
    transport.removeAllListeners()

    try {
      await transport.terminate()
      await exited
    } finally {
      child.kill('SIGKILL')
    }
    expect(child.exitCode).not.toBe(0)
  }
)
