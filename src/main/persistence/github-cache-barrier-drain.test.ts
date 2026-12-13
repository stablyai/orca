import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeTestStores, createSqliteTestStore, testState } from './persistence-test-harness'
import './persistence-session-fixtures'
import {
  SETTLE_TIMEOUT_MS,
  internalsOf,
  openStoreWithSaveInFlight,
  ranBesideSave,
  resetSaveInFlightFixture
} from './github-cache-save-in-flight.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))

describe('GitHub cache barriers with an off-main save in flight', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-test-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    resetSaveInFlightFixture()
  })

  afterEach(async () => {
    resetSaveInFlightFixture()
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
