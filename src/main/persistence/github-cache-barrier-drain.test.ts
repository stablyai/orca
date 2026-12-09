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

// Records any open of the cache (a second save's) while the held save is in flight.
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

async function openStoreWithSaveInFlight(heldSaves = 1) {
  vi.resetModules()
  const { Store } = await import('./loading-store/store')
  const { initDataPath } = await import('./loading-store/user-data-path')
  const { _internals } = await import('./loading-store/github-cache/github-cache-persistence')
  // Under Vitest the client commits in-process (the setup file sets its inline flag).
  const { writeGitHubCacheRowsOffMain: commit } =
    await import('./loading-store/github-cache/github-cache-writer-client')
  initDataPath()
  const held: { resolve: () => void; reject: (error: Error) => void }[] = []
  // The first `heldSaves` saves stay in flight until finished in order; later ones commit for real.
  const writer = vi.fn((...args: Parameters<typeof commit>) => {
    if (writer.mock.calls.length > heldSaves) {
      probe.openedDuringSave ||= probe.saveInFlight
      return commit(...args)
    }
    probe.saveInFlight = true
    return new Promise<void>((resolve, reject) => held.push({ resolve, reject }))
  })
  const finishSave = () => {
    held.shift()?.resolve()
    probe.saveInFlight = held.length > 0
  }
  // Fails the held save and the wait for its writer to exit, so the drain itself rejects.
  const failSaveAndDrain = () => {
    _internals.setOffMainWriterForTests(writer, () => Promise.reject(new Error('exit wait failed')))
    held.shift()?.reject(new Error('write failed'))
    probe.saveInFlight = held.length > 0
  }
  _internals.setOffMainWriterForTests(writer)
  restoreWriter = () => _internals.setOffMainWriterForTests(null)
  const store = createSqliteTestStore(Store)
  // Past the routine interval, so this change starts an off-main save that stays in flight.
  vi.setSystemTime(Date.now() + 4 * 60_000)
  store.setGitHubCache({ pr: { 'o/r#1': entry(1) }, issue: {} })
  expect(writer).toHaveBeenCalledTimes(1)
  store.setGitHubCache({ pr: { 'o/r#1': entry(2) }, issue: {} })
  return { Store, store, writer, finishSave, failSaveAndDrain }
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
  runtime: {
    pendingProfileFlushes: Set<Promise<void>>
    profileStateAuthority: { close?: () => unknown } | null
    writesFrozen: boolean
  }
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

  it('an explicit flush waits for the save, then commits the newer cache off main', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.flushPendingOrThrowAsync())).toBe(false)
    expect(saving.writer).toHaveBeenCalledTimes(2)
    expect(saving.writer.mock.lastCall?.[2]).toMatchObject({ busyTimeoutMs: 500 })

    const reopened = createSqliteTestStore(saving.Store)
    expect(reopened.getGitHubCache().pr['o/r#1']).toEqual({ fetchedAt: 2 })
  })

  it('the quit flush waits for the save, then saves off main', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.flushFinalOrThrowAsync())).toBe(false)
    expect(saving.writer).toHaveBeenCalledTimes(2)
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

  it("maintenance's own flush saves the newer cache off main after the save", async () => {
    const saving = await openStoreWithSaveInFlight()

    const maintenance = saving.store.beginProfileMaintenance()
    expect(await ranBesideSave(saving, maintenance)).toBe(false)
    await maintenance
    expect(saving.writer).toHaveBeenCalledTimes(2)
    expect(saving.writer.mock.lastCall?.[1]).toEqual([
      { key: 'pr\u0000o/r#1', json: '{"fetchedAt":2}' }
    ])
  })

  it('an aborted explicit flush stops waiting on a stalled cache save', async () => {
    const saving = await openStoreWithSaveInFlight()
    const controller = new AbortController()
    let settled = false
    const flush = saving.store.flushPendingOrThrowAsync({ signal: controller.signal })
    void flush.then(
      () => (settled = true),
      () => (settled = true)
    )
    // Bounded: the flush reaches the held cache save and stays there until aborted.
    await vi.waitFor(() => expect(settled).toBe(true), { timeout: 1_000 }).catch(() => {})
    expect(settled).toBe(false)

    controller.abort()
    try {
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: SETTLE_TIMEOUT_MS })
      await expect(flush).rejects.toThrow('Persistence flush aborted')
    } finally {
      saving.finishSave()
    }
  })

  it('an async freeze waits for the save', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.freezeWritesAsync())).toBe(false)
  })

  it('an async freeze waits for a save an aborted flush started after the freeze began', async () => {
    const saving = await openStoreWithSaveInFlight(2)
    const controller = new AbortController()
    const flush = saving.store.flushPendingOrThrowAsync({ signal: controller.signal })
    flush.catch(() => {})
    const freeze = saving.store.freezeWritesAsync()

    // The first save ends; the waiting flush starts its own, then is aborted.
    saving.finishSave()
    await vi.waitFor(() => expect(saving.writer).toHaveBeenCalledTimes(2), {
      timeout: SETTLE_TIMEOUT_MS
    })
    controller.abort()

    expect(await ranBesideSave(saving, freeze)).toBe(false)
  })

  it('recovery maintenance waits for a save an aborted flush started after it began', async () => {
    const saving = await openStoreWithSaveInFlight(2)
    const controller = new AbortController()
    const flush = saving.store.flushPendingOrThrowAsync({ signal: controller.signal })
    flush.catch(() => {})
    const maintenance = saving.store.beginProfileMaintenance({ flush: false })
    maintenance.catch(() => {})

    // The first save ends; the waiting flush starts its own, then is aborted.
    saving.finishSave()
    await vi.waitFor(() => expect(saving.writer).toHaveBeenCalledTimes(2), {
      timeout: SETTLE_TIMEOUT_MS
    })
    controller.abort()

    expect(await ranBesideSave(saving, maintenance)).toBe(false)
  })

  it('an async freeze still closes the profile when the cache drain rejects', async () => {
    const saving = await openStoreWithSaveInFlight()
    const authority = internalsOf(saving.store).runtime.profileStateAuthority
    const close = vi.spyOn(authority!, 'close')
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const freeze = saving.store.freezeWritesAsync()
    freeze.catch(() => {})
    // Fail only once the freeze has frozen writes and is waiting on the cache drain.
    await vi.waitFor(() => expect(internalsOf(saving.store).runtime.writesFrozen).toBe(true), {
      timeout: SETTLE_TIMEOUT_MS
    })
    saving.failSaveAndDrain()

    await expect(freeze).resolves.toBeUndefined()
    expect(close).toHaveBeenCalled()
  })

  it('quit freezes writes so no cache save can start after it', async () => {
    const saving = await openStoreWithSaveInFlight()

    expect(await ranBesideSave(saving, saving.store.flushFinalOrThrowAsync())).toBe(false)
    expect(internalsOf(saving.store).runtime.writesFrozen).toBe(true)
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
