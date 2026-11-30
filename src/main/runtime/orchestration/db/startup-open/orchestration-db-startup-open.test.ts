import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDbOpenData } from './orchestration-db-open-protocol'
import { startOrchestrationDbStartupOpen } from './orchestration-db-startup-open'

const SLOW_OPEN = `
const { parentPort } = require('node:worker_threads')
setTimeout(() => {
  parentPort.postMessage({ ok: true, ms: 150, existed: true })
  parentPort.once('message', () => parentPort.close())
}, 150)
`

const DIES_MID_OPEN = `
setTimeout(() => process.exit(1), 20)
`

const FAILS_WITH_BUSY = `
const { parentPort } = require('node:worker_threads')
parentPort.postMessage({ ok: false, error: 'database is locked', code: 'SQLITE_BUSY' })
`

function spawnEval(code: string, data: OrchestrationDbOpenData): Worker {
  return new Worker(code, { eval: true, workerData: data })
}

describe('orchestration database startup open', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('resolves early callers asynchronously without blocking the event loop', async () => {
    const open = startOrchestrationDbStartupOpen('/unused/orchestration.db', (data) =>
      spawnEval(SLOW_OPEN, data)
    )
    expect(open).not.toBeNull()
    expect(open!.isPending()).toBe(true)

    let ticksWhileOpening = 0
    const tick = setInterval(() => {
      ticksWhileOpening += 1
    }, 10)
    try {
      await open!.whenReady
    } finally {
      clearInterval(tick)
    }

    expect(open!.isPending()).toBe(false)
    expect(ticksWhileOpening).toBeGreaterThan(0)
    await open!.release()
  })

  it('retries once when the worker dies mid-open and resolves when the retry succeeds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let spawns = 0
    const open = startOrchestrationDbStartupOpen('/unused/orchestration.db', (data) => {
      spawns += 1
      return spawnEval(spawns === 1 ? DIES_MID_OPEN : SLOW_OPEN, data)
    })
    expect(open).not.toBeNull()

    await open!.whenReady
    expect(spawns).toBe(2)
    expect(open!.isPending()).toBe(false)
    await open!.release()
  })

  it('rejects instead of hanging when the worker dies on both attempts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let spawns = 0
    const open = startOrchestrationDbStartupOpen('/unused/orchestration.db', (data) => {
      spawns += 1
      return spawnEval(DIES_MID_OPEN, data)
    })
    expect(open).not.toBeNull()

    await expect(open!.whenReady).rejects.toThrow(/exited unexpectedly/)
    expect(spawns).toBe(2)
    expect(open!.isPending()).toBe(false)
    await open!.release()
  })

  it('rejects immediately on a SQLite open error without retrying', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let spawns = 0
    const open = startOrchestrationDbStartupOpen('/unused/orchestration.db', (data) => {
      spawns += 1
      return spawnEval(FAILS_WITH_BUSY, data)
    })
    expect(open).not.toBeNull()

    await expect(open!.whenReady).rejects.toMatchObject({
      message: 'database is locked',
      code: 'SQLITE_BUSY'
    })
    expect(spawns).toBe(1)
    expect(open!.isPending()).toBe(false)
    await open!.release()
  })

  it('does not retry when release() is called while an open is in flight', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let spawns = 0
    const open = startOrchestrationDbStartupOpen('/unused/orchestration.db', (data) => {
      spawns += 1
      return spawnEval(DIES_MID_OPEN, data)
    })
    expect(open).not.toBeNull()

    await open!.release()
    expect(spawns).toBe(1)
    expect(open!.isPending()).toBe(false)
  })
})
