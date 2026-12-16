import { mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFsPromises from 'node:fs/promises'
import { acquireOrcadInstanceLock, type OrcadInstanceLockHooks } from './orcad-instance-lock'
import { readOrcadInstanceLockRecord } from './orcad-instance-lock-record'
import type * as OrcadInstanceLockReclaim from './orcad-instance-lock-reclaim'

type Deferred = { promise: Promise<void>; resolve: () => void }

const pendingReleases: (() => void)[] = []

function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  pendingReleases.push(resolve)
  return { promise, resolve }
}

const gate = vi.hoisted(
  (): {
    beforeOpen: (() => Promise<void>) | null
    beforeUtimes: (() => Promise<void>) | null
    failNextOpen: boolean
    openCalls: number
    openHandles: number
    utimesCalls: number
    inFlightSettled: Promise<void>[]
  } => ({
    beforeOpen: null,
    beforeUtimes: null,
    failNextOpen: false,
    openCalls: 0,
    openHandles: 0,
    utimesCalls: 0,
    inFlightSettled: []
  })
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      gate.openCalls += 1
      let done!: () => void
      const settled = new Promise<void>((resolve) => {
        done = resolve
      })
      gate.inFlightSettled.push(settled)
      try {
        if (gate.beforeOpen) {
          const wait = gate.beforeOpen
          gate.beforeOpen = null
          await wait()
        }
        if (gate.failNextOpen) {
          gate.failNextOpen = false
          throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
        }
        const handle = await actual.open(...args)
        gate.openHandles += 1
        const realUtimes = handle.utimes.bind(handle)
        const realClose = handle.close.bind(handle)
        handle.utimes = async (atime, mtime) => {
          if (gate.beforeUtimes) {
            const wait = gate.beforeUtimes
            gate.beforeUtimes = null
            await wait()
          }
          gate.utimesCalls += 1
          return realUtimes(atime, mtime)
        }
        let closed = false
        handle.close = async () => {
          try {
            return await realClose()
          } finally {
            if (!closed) {
              closed = true
              gate.openHandles -= 1
              done()
            }
          }
        }
        return handle
      } catch (error) {
        done()
        throw error
      }
    }
  }
})

// The gates below target the refresh's open, so the beat's ownership read stays off the mocked open.
vi.mock('./orcad-instance-lock-reclaim', async (importOriginal) => {
  const actual = await importOriginal<typeof OrcadInstanceLockReclaim>()
  return {
    ...actual,
    readBoundedLockFileAsync: async (path: string) => actual.readBoundedLockFile(path)
  }
})

const SENTINEL_MS = Date.UTC(2020, 0, 1)
const HEARTBEAT_MS = Date.UTC(2026, 6, 1)
const NEXT_HEARTBEAT_MS = Date.UTC(2026, 6, 1, 0, 1)
const roots: string[] = []
const activeLocks: { release: () => void }[] = []

function acquireTrackedLock(
  root: string,
  overrides: OrcadInstanceLockHooks = {}
): ReturnType<typeof acquireOrcadInstanceLock> {
  const lock = acquireOrcadInstanceLock(root, hooks(overrides))
  activeLocks.push(lock)
  return lock
}

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orcad-lock-ts-'))
  roots.push(root)
  return root
}

function hooks(overrides: OrcadInstanceLockHooks = {}): OrcadInstanceLockHooks {
  return {
    identity: () => 'uid-1000',
    version: () => '1.0.0-test',
    startedAtMs: () => 1_000,
    incarnation: () => null,
    holderIdentity: () => 'matches',
    processIsAlive: () => false,
    machineIdentity: () => 'machine-a',
    dataRootIsOnLocalDisk: () => true,
    ...overrides
  }
}

async function flushRefreshes(): Promise<void> {
  // The beat starts its refresh only after its own read resolves.
  await new Promise<void>((resolve) => setImmediate(resolve))
  await Promise.all(gate.inFlightSettled.splice(0))
  await new Promise<void>((resolve) => setImmediate(resolve))
}

afterEach(async () => {
  gate.beforeOpen = null
  gate.beforeUtimes = null
  gate.failNextOpen = false
  try {
    for (const release of pendingReleases.splice(0)) {
      release()
    }
    for (const lock of activeLocks.splice(0)) {
      lock.release()
    }
    await flushRefreshes()
  } finally {
    gate.openCalls = 0
    gate.openHandles = 0
    gate.utimesCalls = 0
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

describe('orcad lock timestamp refresh', () => {
  it('updates the lock mtime asynchronously off the beat turn and keeps at most one refresh in flight', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(HEARTBEAT_MS - 60_000)

    const root = makeRoot()
    const lock = acquireTrackedLock(root)
    utimesSync(lock.path, new Date(SENTINEL_MS), new Date(SENTINEL_MS))

    const openEntered = deferred()
    const allowOpen = deferred()
    gate.beforeOpen = async () => {
      openEntered.resolve()
      await allowOpen.promise
    }

    vi.advanceTimersByTime(60_000)
    await openEntered.promise

    // Timestamp write has not blocked the beat turn; overlapping beat is deduplicated.
    expect(Math.trunc(statSync(lock.path).mtimeMs)).toBe(SENTINEL_MS)
    vi.advanceTimersByTime(60_000)
    expect(gate.openCalls).toBe(1)

    allowOpen.resolve()
    await flushRefreshes()

    expect(Math.trunc(statSync(lock.path).mtimeMs)).toBe(NEXT_HEARTBEAT_MS)
    expect(gate.openHandles).toBe(0)
    lock.release()
  })

  it('does not overwrite a successor timestamp when released while open is pending', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(HEARTBEAT_MS - 60_000)

    const root = makeRoot()
    const lock = acquireTrackedLock(root)

    const openEntered = deferred()
    const allowOpen = deferred()
    gate.beforeOpen = async () => {
      openEntered.resolve()
      await allowOpen.promise
    }

    vi.advanceTimersByTime(60_000)
    await openEntered.promise

    lock.release()
    const successor = acquireTrackedLock(root)
    utimesSync(successor.path, new Date(SENTINEL_MS), new Date(SENTINEL_MS))

    allowOpen.resolve()
    await flushRefreshes()

    expect(readOrcadInstanceLockRecord(successor.path)?.nonce).toBe(successor.record.nonce)
    expect(Math.trunc(statSync(successor.path).mtimeMs)).toBe(SENTINEL_MS)
    expect(gate.utimesCalls).toBe(0)
    expect(gate.openHandles).toBe(0)
    successor.release()
  })

  it('preserves a successor timestamp on takeover without release while open or utimes is pending', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(HEARTBEAT_MS - 60_000)

    // Case 1: takeover lands while open is pending (missed release / before onExclusivityLost).
    const rootOpen = makeRoot()
    const lockOpen = acquireTrackedLock(rootOpen)
    const openEntered = deferred()
    const allowOpen = deferred()
    gate.beforeOpen = async () => {
      openEntered.resolve()
      await allowOpen.promise
    }

    vi.advanceTimersByTime(60_000)
    await openEntered.promise

    const successorOpen = acquireTrackedLock(rootOpen, { processIsAlive: () => false })
    utimesSync(successorOpen.path, new Date(SENTINEL_MS), new Date(SENTINEL_MS))

    allowOpen.resolve()
    await flushRefreshes()

    expect(readOrcadInstanceLockRecord(successorOpen.path)?.nonce).toBe(successorOpen.record.nonce)
    expect(Math.trunc(statSync(successorOpen.path).mtimeMs)).toBe(SENTINEL_MS)
    expect(gate.utimesCalls).toBe(0)
    expect(gate.openHandles).toBe(0)
    lockOpen.release()
    successorOpen.release()

    // Case 2: atomic takeover lands after handle verification while utimes is pending.
    const rootUtimes = makeRoot()
    const lockUtimes = acquireTrackedLock(rootUtimes)
    const utimesEntered = deferred()
    const allowUtimes = deferred()
    gate.beforeUtimes = async () => {
      utimesEntered.resolve()
      await allowUtimes.promise
    }

    vi.advanceTimersByTime(60_000)
    await utimesEntered.promise

    const successorUtimes = acquireTrackedLock(rootUtimes, { processIsAlive: () => false })
    utimesSync(successorUtimes.path, new Date(SENTINEL_MS), new Date(SENTINEL_MS))

    allowUtimes.resolve()
    await flushRefreshes()

    expect(readOrcadInstanceLockRecord(successorUtimes.path)?.nonce).toBe(
      successorUtimes.record.nonce
    )
    expect(Math.trunc(statSync(successorUtimes.path).mtimeMs)).toBe(SENTINEL_MS)
    expect(gate.openHandles).toBe(0)
    lockUtimes.release()
    successorUtimes.release()
  })

  it('clears the in-flight guard after a failed refresh so the next heartbeat updates the lock', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(HEARTBEAT_MS - 60_000)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const root = makeRoot()
    const lock = acquireTrackedLock(root)
    utimesSync(lock.path, new Date(SENTINEL_MS), new Date(SENTINEL_MS))

    gate.failNextOpen = true
    vi.advanceTimersByTime(60_000)
    await flushRefreshes()

    expect(Math.trunc(statSync(lock.path).mtimeMs)).toBe(SENTINEL_MS)
    expect(warnSpy).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(60_000)
    await flushRefreshes()

    expect(Math.trunc(statSync(lock.path).mtimeMs)).toBe(NEXT_HEARTBEAT_MS)
    expect(gate.openHandles).toBe(0)
    lock.release()
  })
})
