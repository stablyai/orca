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

// Each test imports a fresh persistence module; this restores the one it stubbed.
let restoreWriter: (() => void) | null = null

async function openStoreWithSaveInFlight() {
  vi.resetModules()
  const { Store } = await import('./loading-store/store')
  const { initDataPath } = await import('./loading-store/user-data-path')
  const { _internals } = await import('./loading-store/github-cache/github-cache-persistence')
  const { writeGitHubCacheRowsInWorker } =
    await import('./loading-store/github-cache/github-cache-writer-worker-entry')
  initDataPath()
  let finishSave!: () => void
  let gatedFirst = false
  const writer = vi.fn(
    (
      dataFile: string,
      rows: Parameters<typeof writeGitHubCacheRowsInWorker>[0]['rows'],
      options: { busyTimeoutMs: number; importedLegacyFileHash: string | null }
    ) => {
      if (!gatedFirst) {
        gatedFirst = true
        probe.saveInFlight = true
        return new Promise<void>((resolve) => {
          finishSave = () => {
            probe.saveInFlight = false
            resolve()
          }
        })
      }
      probe.openedDuringSave ||= probe.saveInFlight
      const result = writeGitHubCacheRowsInWorker({ id: 1, dataFile, rows, ...options })
      return result.ok ? Promise.resolve() : Promise.reject(new Error(result.error))
    }
  )
  _internals.setOffMainWriterForTests(writer)
  restoreWriter = () => _internals.setOffMainWriterForTests(null)
  const store = createSqliteTestStore(Store)
  // Past the routine interval, so this change starts an off-main save that stays in flight.
  vi.setSystemTime(Date.now() + 4 * 60_000)
  store.setGitHubCache({ pr: { 'o/r#1': entry(1) }, issue: {} })
  expect(writer).toHaveBeenCalledTimes(1)
  store.setGitHubCache({ pr: { 'o/r#1': entry(2) }, issue: {} })
  return { Store, store, finishSave: () => finishSave() }
}

type SaveInFlight = Awaited<ReturnType<typeof openStoreWithSaveInFlight>>

// Short on purpose: a path that never settles fails on an assertion, not the test timeout.
const SETTLE_TIMEOUT_MS = 2_000

/**
 * Whether `operation` settled (or opened the cache on main) while the save was still in flight.
 * A path that drains stays pending, so it is given a bounded moment before the save finishes.
 */
async function ranBesideSave(
  { finishSave }: SaveInFlight,
  operation: Promise<unknown>
): Promise<boolean> {
  let settledBesideSave: boolean | null = null
  const record = () => {
    settledBesideSave = probe.saveInFlight
  }
  void operation.then(record, record)
  const settledOrOpened = () => settledBesideSave !== null || probe.openedDuringSave
  await vi.waitFor(() => expect(settledOrOpened()).toBe(true), { timeout: 1_000 }).catch(() => {})
  finishSave()
  await vi.waitFor(() => expect(settledBesideSave).not.toBeNull(), {
    timeout: SETTLE_TIMEOUT_MS
  })
  return probe.openedDuringSave || settledBesideSave === true
}

/** Store internals the fatal-stop and rejected-quit paths need to reach. */
type StoreInternals = {
  runtime: { pendingProfileFlushes: Set<Promise<void>> }
}

function internalsOf(store: SaveInFlight['store']): StoreInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reaches the private runtime to stage a rejected profile flush.
  return store as unknown as StoreInternals
}

describe('GitHub cache barriers with an off-main save in flight', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-test-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    probe.saveInFlight = false
    probe.openedDuringSave = false
  })

  afterEach(async () => {
    restoreWriter?.()
    restoreWriter = null
    vi.useRealTimers()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('an explicit flush waits for the save, then commits the newer cache', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.flushPendingOrThrowAsync())).toBe(false)

    const reopened = createSqliteTestStore(saving.Store)
    expect(reopened.getGitHubCache().pr['o/r#1']).toEqual({ fetchedAt: 2 })
  })

  it('the quit flush waits for the save before its own write', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.flushFinalOrThrowAsync())).toBe(false)
  })

  it('a quit whose final flush is skipped still waits for the save', async () => {
    const saving = await openStoreWithSaveInFlight()
    // A rejected profile flush skips the final save, leaving only the quit's own drain.
    const rejected = Promise.reject(new Error('profile flush failed'))
    rejected.catch(() => {})
    internalsOf(saving.store).runtime.pendingProfileFlushes.add(rejected)

    const quit = saving.store.flushFinalOrThrowAsync()
    expect(await ranBesideSave(saving, quit)).toBe(false)
    await expect(quit).rejects.toThrow('profile flush failed')
    internalsOf(saving.store).runtime.pendingProfileFlushes.delete(rejected)
  })

  it('profile maintenance waits for the save before pausing the profile', async () => {
    const saving = await openStoreWithSaveInFlight()

    const maintenance = saving.store.beginProfileMaintenance({ flush: false })
    expect(await ranBesideSave(saving, maintenance)).toBe(false)
    await maintenance
  })

  it('an async freeze waits for the save', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.freezeWritesAsync())).toBe(false)
  })

  it('a thrown durable mutation stops persistence only after the save', async () => {
    const saving = await openStoreWithSaveInFlight()

    const failed = saving.store.runDurableMutation(() => {
      throw new Error('mutation failed')
    })
    expect(await ranBesideSave(saving, failed)).toBe(false)
    await expect(failed).rejects.toThrow('mutation failed')
  })
})
