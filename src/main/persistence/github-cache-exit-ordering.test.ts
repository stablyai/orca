import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeTestStores, testState } from './persistence-test-harness'
import './persistence-session-fixtures'
import {
  SETTLE_TIMEOUT_MS,
  internalsOf,
  openStoreWithSaveInFlight,
  probe,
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

describe('profile exits freeze before draining GitHub cache saves', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-test-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    resetSaveInFlightFixture()
  })

  afterEach(async () => {
    resetSaveInFlightFixture()
    vi.useRealTimers()
    try {
      await closeTestStores()
    } finally {
      rmSync(testState.dir, { recursive: true, force: true })
    }
  })

  it('failed maintenance waits for a save an aborted flush started before it closes', async () => {
    const saving = await openStoreWithSaveInFlight(2)
    const runtime = internalsOf(saving.store).runtime
    // Records whether the profile closed while a save could still hold the cache file.
    const closedBesideSave: boolean[] = []
    const authority = runtime.profileStateAuthority!
    const close = authority.close!.bind(authority)
    vi.spyOn(authority, 'close').mockImplementation(() => {
      closedBesideSave.push(probe.saveInFlight)
      return close()
    })
    try {
      const flushAbort = new AbortController()
      const flush = saving.store.flushPendingOrThrowAsync({ signal: flushAbort.signal })
      flush.catch(() => {})
      const maintenanceAbort = new AbortController()
      const maintenance = saving.store.beginProfileMaintenance({
        flush: false,
        signal: maintenanceAbort.signal
      })
      maintenance.catch(() => {})

      // The first save ends; the waiting flush starts its own, then both are aborted, so
      // maintenance fails before pausing and exits through its failure path.
      saving.finishSave()
      await vi.waitFor(() => expect(saving.writer).toHaveBeenCalledTimes(2), {
        timeout: SETTLE_TIMEOUT_MS
      })
      flushAbort.abort()
      maintenanceAbort.abort()

      expect(await ranBesideSave(saving, maintenance)).toBe(false)
      await expect(maintenance).rejects.toMatchObject({ name: 'AbortError' })
      expect(closedBesideSave).toEqual([false])
    } finally {
      // Teardown freezes the store, which would re-raise this test's maintenance failure.
      runtime.pendingProfileMaintenance = null
    }
  })

  it('an exit freezes before draining, so a flush aborted earlier starts no save after it', async () => {
    const saving = await openStoreWithSaveInFlight(2)
    const flushAbort = new AbortController()
    const flush = saving.store.flushPendingOrThrowAsync({ signal: flushAbort.signal })
    let flushSettled = false
    void flush.then(
      () => (flushSettled = true),
      () => (flushSettled = true)
    )
    // Bounded: the flush parks on the held save; aborting then leaves its save waiting there.
    await vi.waitFor(() => expect(flushSettled).toBe(true), { timeout: 1_000 }).catch(() => {})
    expect(flushSettled).toBe(false)
    // Aborted before the exit begins: the flush settles, but its save still waits on the held one.
    flushAbort.abort()
    await expect(flush).rejects.toThrow('Persistence flush aborted')

    const freeze = saving.store.freezeWritesAsync()
    // Draining before freezing would let the waiting save start once the held one ends.
    expect(await ranBesideSave(saving, freeze)).toBe(false)
    expect(saving.writer).toHaveBeenCalledTimes(1)
  })
})
