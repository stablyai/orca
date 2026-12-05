import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type * as SavedIds from './runtime-environment-saved-ids'

type ReadState = {
  settled: number
  failWithout: string | null
  /** Sampled when the fault fires, to prove the server was still held at that read. */
  probe: (() => boolean) | null
  faulted: { settled: number; held: boolean } | null
}
const { getPathMock, reads } = vi.hoisted(() => {
  const readState: ReadState = { settled: 0, failWithout: null, probe: null, faulted: null }
  return { getPathMock: vi.fn(), reads: readState }
})
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: getPathMock },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))
// Real registry reads; a test can fail the read that sees a server gone, as a worker error would.
vi.mock('./runtime-environment-saved-ids', async (importOriginal) => {
  const actual = await importOriginal<typeof SavedIds>()
  return {
    readSavedRuntimeEnvironmentIds: (
      ...args: Parameters<typeof actual.readSavedRuntimeEnvironmentIds>
    ) =>
      actual.readSavedRuntimeEnvironmentIds(...args).then((saved) => {
        reads.settled += 1
        if (saved && reads.failWithout !== null && !saved.has(reads.failWithout)) {
          reads.failWithout = null
          reads.faulted = { settled: reads.settled, held: reads.probe?.() ?? false }
          return null
        }
        return saved
      })
  }
})

import { startRemovedServerFixture } from './removed-server.test-fixture'
import {
  createRemovedRuntimeEnvironmentReconciler,
  watchRemovedRuntimeEnvironmentTransports
} from './runtime-environment-removed-transports'

const userDataPath = mkdtempSync(join(tmpdir(), 'orca-removed-headless-'))
getPathMock.mockReturnValue(userDataPath)
let fixture: Awaited<ReturnType<typeof startRemovedServerFixture>>
let stopWatch: (() => void) | undefined

beforeAll(async () => {
  fixture = await startRemovedServerFixture(userDataPath)
})
afterEach(() => {
  stopWatch?.()
  reads.failWithout = null
})
afterAll(() => {
  fixture.close()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('headless serve: a server removed outside the app stops redialing', () => {
  it('retires it after the read that saw the removal failed, with no further write, and keeps the saved one', async () => {
    fixture.save([{ id: fixture.keptId }, { id: 'quiet' }])
    stopWatch = watchRemovedRuntimeEnvironmentTransports(userDataPath)
    fixture.dial(fixture.keptId)
    fixture.dial('quiet')
    await vi.waitFor(() => expect(fixture.held().has('quiet')).toBe(true), { timeout: 5_000 })

    reads.failWithout = 'quiet'
    reads.probe = () => fixture.held().has('quiet')
    fixture.save([{ id: fixture.keptId }])

    await vi.waitFor(() => expect(fixture.held().has('quiet')).toBe(false), { timeout: 5_000 })
    // That read did see the removal and fail while the server was held; a later read retired it.
    expect(reads.faulted?.held).toBe(true)
    expect(reads.settled).toBeGreaterThan(reads.faulted?.settled ?? Infinity)
    expect(fixture.held().has(fixture.keptId)).toBe(true)
  })

  it('retires a transport that publishes after the removal scan, with no further write', async () => {
    fixture.save([{ id: fixture.keptId }, { id: 'late' }])
    stopWatch = watchRemovedRuntimeEnvironmentTransports(userDataPath)
    const before = reads.settled
    fixture.save([{ id: fixture.keptId }])
    await vi.waitFor(() => expect(reads.settled).toBeGreaterThan(before), { timeout: 5_000 })

    // A caller that resolved `late` before the write opens its socket only now.
    fixture.dial('late')

    await vi.waitFor(() => expect(fixture.held().has('late')).toBe(false), { timeout: 5_000 })
  })
})

describe('createRemovedRuntimeEnvironmentReconciler', () => {
  it('settles with no timer when the list was never written and nothing is held', async () => {
    vi.useFakeTimers()
    const readKnown = vi.fn(async () => null)
    const reconciler = createRemovedRuntimeEnvironmentReconciler({
      readKnown,
      listHeldIds: () => [],
      retire: vi.fn()
    })

    reconciler.request()
    await vi.advanceTimersByTimeAsync(10 * 60_000)

    expect(readKnown).toHaveBeenCalledTimes(1)
    reconciler.stop()
    vi.useRealTimers()
  })

  it('retries a server still held after its retirement, then stops once it is gone', async () => {
    vi.useFakeTimers()
    const readAt: number[] = []
    const held = new Set(['gone'])
    let attempts = 0
    const reconciler = createRemovedRuntimeEnvironmentReconciler({
      readKnown: async () => {
        readAt.push(Date.now())
        return new Set<string>()
      },
      listHeldIds: () => held,
      // The first attempt leaves it held, as a throwing step would.
      retire: (environmentId) => {
        attempts += 1
        if (attempts > 1) {
          held.delete(environmentId)
        }
      }
    })
    const startedAt = Date.now()

    reconciler.request()
    await vi.advanceTimersByTimeAsync(10 * 60_000)

    expect(readAt.map((at) => at - startedAt)).toEqual([0, 1_000])
    reconciler.stop()
    vi.useRealTimers()
  })
})
