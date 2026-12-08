import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeTestStores, createSqliteTestStore, testState } from './persistence-test-harness'
import './persistence-session-fixtures'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type * as GitHubCacheDatabase from './loading-store/github-cache/github-cache-database'

type PrCacheEntry = PersistedState['githubCache']['pr'][string]

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

const { probe } = vi.hoisted(() => ({ probe: { saveInFlight: false, openedDuringSave: false } }))

// Records a main-thread open of the cache (a barrier's write) while the off-main save is in flight.
vi.mock('./loading-store/github-cache/github-cache-database', async (importOriginal) => {
  const actual = await importOriginal<typeof GitHubCacheDatabase>()
  return {
    ...actual,
    openGitHubCacheRows: (...args: Parameters<typeof actual.openGitHubCacheRows>) => {
      probe.openedDuringSave ||= probe.saveInFlight
      return actual.openGitHubCacheRows(...args)
    }
  }
})

function entry(fetchedAt: number): PrCacheEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store persists cache entries opaquely; the reload assertion compares exactly this shape.
  return { fetchedAt } as PrCacheEntry
}

async function openStoreWithSaveInFlight() {
  vi.resetModules()
  const { Store } = await import('./loading-store/store')
  const { initDataPath } = await import('./loading-store/user-data-path')
  const { _internals } = await import('./loading-store/github-cache/github-cache-persistence')
  initDataPath()
  let finishSave!: () => void
  const writer = vi.fn(() => {
    probe.saveInFlight = true
    return new Promise<void>((resolve) => {
      finishSave = () => {
        probe.saveInFlight = false
        resolve()
      }
    })
  })
  _internals.setOffMainWriterForTests(writer)
  const store = createSqliteTestStore(Store)
  // Past the routine interval, so this change starts an off-main save that stays in flight.
  vi.setSystemTime(Date.now() + 4 * 60_000)
  store.setGitHubCache({ pr: { 'o/r#1': entry(1) }, issue: {} })
  expect(writer).toHaveBeenCalledTimes(1)
  store.setGitHubCache({ pr: { 'o/r#1': entry(2) }, issue: {} })
  return { Store, store, finishSave: () => finishSave(), reset: _internals }
}

/** Gives a barrier that skips the drain time to open the cache on main beside the save. */
async function barrierOpenedBesideSave(): Promise<boolean> {
  await vi
    .waitFor(() => expect(probe.openedDuringSave).toBe(true), { timeout: 1_000 })
    .catch(() => {})
  return probe.openedDuringSave
}

describe('GitHub cache barriers with an off-main save in flight', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-test-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    probe.saveInFlight = false
    probe.openedDuringSave = false
  })

  afterEach(async () => {
    vi.useRealTimers()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('an explicit flush waits for the save, then commits the newer cache', async () => {
    const { Store, store, finishSave, reset } = await openStoreWithSaveInFlight()

    const flush = store.flushPendingOrThrowAsync()
    expect(await barrierOpenedBesideSave()).toBe(false)

    finishSave()
    await flush
    reset.setOffMainWriterForTests(null)
    expect(createSqliteTestStore(Store).getGitHubCache().pr['o/r#1']).toEqual({ fetchedAt: 2 })
  })

  it('the quit flush waits for the save before its own write', async () => {
    const { store, finishSave, reset } = await openStoreWithSaveInFlight()

    const quit = store.flushFinalOrThrowAsync()
    expect(await barrierOpenedBesideSave()).toBe(false)

    finishSave()
    await quit
    reset.setOffMainWriterForTests(null)
  })
})
