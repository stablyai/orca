import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { batchMayStillRun, stopBatchesOnSignal } from './computer-batch-stop'

describe('stopping batches from the caller side', () => {
  it('stops the running batches before a signal ends the process', async () => {
    const events: string[] = []
    const source = Object.assign(new EventEmitter(), {
      pid: 42,
      kill: (pid: number, signal: string) => events.push(`kill ${pid} ${signal}`)
    })
    stopBatchesOnSignal(async () => {
      await Promise.resolve()
      events.push('stopped run-1')
    }, source)

    source.emit('SIGTERM')
    await new Promise((resolve) => setImmediate(resolve))

    expect(events).toEqual(['stopped run-1', 'kill 42 SIGTERM'])
    // Raised again with no handler left, so the process ends the usual way.
    expect(source.listenerCount('SIGTERM') + source.listenerCount('SIGINT')).toBe(0)
  })

  it('does not stop a run id after the runtime refused the batch that used it', () => {
    const refused = new RuntimeRpcFailureError({
      id: '1',
      ok: false,
      error: {
        code: 'invalid_argument',
        message: 'A step batch with run id run-1 has not finished'
      },
      _meta: { runtimeId: 'r' }
    })
    expect(batchMayStillRun(refused)).toBe(false)
    expect(batchMayStillRun(new RuntimeClientError('runtime_timeout', 'no answer'))).toBe(true)
  })
})
