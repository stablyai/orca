import { expect, vi } from 'vitest'
import { createSqliteTestStore } from './persistence-test-harness'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'

type PrCacheEntry = PersistedState['githubCache']['pr'][string]

/** Whether a held save is in flight, and whether another save started while it was. */
export const probe = { saveInFlight: false, openedDuringSave: false }

function entry(fetchedAt: number): PrCacheEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store persists cache entries opaquely; the reload assertion compares exactly this shape.
  return { fetchedAt } as PrCacheEntry
}

// Each test imports a fresh persistence module; this restores the one it stubbed.
let restoreWriter: (() => void) | null = null

export async function openStoreWithSaveInFlight(heldSaves = 1) {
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
      // A second save starting while the held one is in flight is the overlap drains prevent.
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
  restoreWriter = () => {
    // A test that failed early must not leave a save holding up the store's teardown.
    while (held.length > 0) {
      finishSave()
    }
    _internals.setOffMainWriterForTests(null)
  }
  const store = createSqliteTestStore(Store)
  // Past the routine interval, so this change starts an off-main save that stays in flight.
  vi.setSystemTime(Date.now() + 4 * 60_000)
  store.setGitHubCache({ pr: { 'o/r#1': entry(1) }, issue: {} })
  expect(writer).toHaveBeenCalledTimes(1)
  store.setGitHubCache({ pr: { 'o/r#1': entry(2) }, issue: {} })
  return { Store, store, writer, finishSave, failSaveAndDrain }
}

export type SaveInFlight = Awaited<ReturnType<typeof openStoreWithSaveInFlight>>

// Short on purpose: a path that never settles fails on an assertion, not the test timeout.
export const SETTLE_TIMEOUT_MS = 2_000

/**
 * Whether `operation` settled while a held save was still in flight, or another save started
 * beside it.
 * A path that drains stays pending, so it is given a bounded moment before the save finishes.
 */
export async function ranBesideSave(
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
    pendingProfileMaintenance: Promise<void> | null
    profileStateAuthority: { close?: () => unknown } | null
    writesFrozen: boolean
  }
}

export function internalsOf(store: SaveInFlight['store']): StoreInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reaches the private runtime to stage a rejected profile flush.
  return store as unknown as StoreInternals
}

/** Resets the probe and restores the writer the last store stubbed; call around each test. */
export function resetSaveInFlightFixture(): void {
  restoreWriter?.()
  restoreWriter = null
  probe.saveInFlight = false
  probe.openedDuringSave = false
}
