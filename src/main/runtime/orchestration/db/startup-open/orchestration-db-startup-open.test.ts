import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPEN_STATE, type OrchestrationDbOpenData } from './orchestration-db-open-protocol'
import { startOrchestrationDbStartupOpen } from './orchestration-db-startup-open'

// Stand-ins for the open thread: claim the open as the real entry does, then finish or die inside it.
const CLAIM = `
const { parentPort, workerData } = require('node:worker_threads')
const { state } = workerData
if (Atomics.compareExchange(state, 0, ${OPEN_STATE.NOT_STARTED}, ${OPEN_STATE.THREAD_OPENING}) !== 0) process.exit(0)
`
const SLOW_MIGRATION = `${CLAIM}
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
Atomics.store(state, 0, ${OPEN_STATE.THREAD_DONE})
Atomics.notify(state, 0)
parentPort.postMessage({ ok: true, ms: 300 })
parentPort.once('message', () => parentPort.close())
`
const DIES_MID_OPEN = `${CLAIM}
process.exit(1)
`

type StartedOpen = NonNullable<ReturnType<typeof startOrchestrationDbStartupOpen>>

function startWith(code: string): { open: StartedOpen; state: () => number } {
  const captured: { state?: Int32Array } = {}
  const open = startOrchestrationDbStartupOpen(
    '/unused/orchestration.db',
    (data: OrchestrationDbOpenData) => {
      captured.state = data.state
      return new Worker(code, { eval: true, workerData: data })
    }
  )
  const state = captured.state
  if (!open || !state) {
    throw new Error('open thread did not start')
  }
  return { open, state: () => Atomics.load(state, 0) }
}

function untilClaimed(state: () => number): void {
  while (state() === OPEN_STATE.NOT_STARTED) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
  }
}

describe('orchestration database startup open', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('waits out a migration of any length instead of failing the synchronous caller', async () => {
    const { open, state } = startWith(SLOW_MIGRATION)
    untilClaimed(state)
    // Every clock read is three minutes later: a time cap on the wait would fire at once.
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 180_000))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(() => open.waitSync()).not.toThrow()
    expect(state()).toBe(OPEN_STATE.THREAD_DONE)
    await open.release()
  })

  it('hands the open back to main when the thread dies inside it', async () => {
    const { open, state } = startWith(DIES_MID_OPEN)
    await open.settled

    expect(state()).toBe(OPEN_STATE.THREAD_FAILED)
    // Returns at once: main opens the database itself, as it would without the thread.
    expect(() => open.waitSync()).not.toThrow()
    await open.release()
  })
})
