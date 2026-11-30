import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { orchestrationStartupWaitFor } from '../../../rpc/dispatch/orchestration-startup-wait'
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
    expect(open!.isWarmed()).toBe(false)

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
    expect(open!.isWarmed()).toBe(true)
    expect(ticksWhileOpening).toBeGreaterThan(0)
    await open!.release()
    expect(open!.isWarmed()).toBe(false)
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
    expect(open!.isWarmed()).toBe(true)
    await open!.release()
  })

  it('falls back to main instead of hanging when the worker dies on both attempts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let spawns = 0
    const open = startOrchestrationDbStartupOpen('/unused/orchestration.db', (data) => {
      spawns += 1
      return spawnEval(DIES_MID_OPEN, data)
    })
    expect(open).not.toBeNull()

    await expect(open!.whenReady).resolves.toBeUndefined()
    expect(spawns).toBe(2)
    expect(open!.isPending()).toBe(false)
    expect(open!.isWarmed()).toBe(false)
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
    expect(open!.isWarmed()).toBe(false)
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

  it('aborts pending RPC startup waits on disconnect and only gates DB-touching methods', async () => {
    const deferred = Promise.withResolvers<void>()
    const runtime = {
      isOrchestrationDbStartupPending: () => true,
      orchestrationDbStartupOpened: () => deferred.promise
    }

    expect(
      orchestrationStartupWaitFor(runtime, { id: '1', method: 'terminal.multiplex', authToken: '' })
    ).toBeNull()
    expect(
      orchestrationStartupWaitFor(runtime, { id: '2', method: 'agentSession.send', authToken: '' })
    ).toBeNull()

    const controller = new AbortController()
    const wait = orchestrationStartupWaitFor(
      runtime,
      { id: '3', method: 'bots.update', authToken: '' },
      [controller.signal]
    )
    expect(wait).not.toBeNull()
    controller.abort()
    await expect(wait!).rejects.toThrow('runtime_unavailable')

    const folderDeleteWait = orchestrationStartupWaitFor(runtime, {
      id: '4',
      method: 'folderWorkspace.delete',
      authToken: ''
    })
    expect(folderDeleteWait).not.toBeNull()
    deferred.resolve()
    await expect(folderDeleteWait!).resolves.toBeUndefined()
  })
})
