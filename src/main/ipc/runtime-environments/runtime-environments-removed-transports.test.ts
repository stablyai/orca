import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type * as SavedIds from './catalog/runtime-environment-saved-ids'
import type { Store } from '../../persistence/loading-store/store'

const { getPathMock, reads, browserRelease } = vi.hoisted(() => ({
  getPathMock: vi.fn(),
  reads: { settled: 0 },
  browserRelease: { fail: false }
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: getPathMock },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))
vi.mock('./catalog/runtime-environment-saved-ids', async (importOriginal) => {
  const actual = await importOriginal<typeof SavedIds>()
  return {
    readSavedRuntimeEnvironmentIds: (
      ...args: Parameters<typeof actual.readSavedRuntimeEnvironmentIds>
    ) =>
      actual.readSavedRuntimeEnvironmentIds(...args).then((saved) => {
        reads.settled += 1
        return saved
      })
  }
})
// Unrelated IPC registrations and recorders; the removal path itself runs for real.
vi.mock('./connectivity/runtime-environment-connectivity-handlers', () => ({
  registerRuntimeEnvironmentConnectivityHandlers: vi.fn(),
  registerRuntimeEnvironmentPassiveHandlers: vi.fn()
}))
vi.mock('./lazy-runtime-environment-handlers', () => ({
  registerLazyRuntimeEnvironmentHandlers: vi.fn()
}))
vi.mock('./subscriptions/runtime-environment-subscription-handlers', () => ({
  registerRuntimeEnvironmentSubscriptionHandlers: vi.fn()
}))
vi.mock('./port-forwarding/runtime-environment-port-forward-handlers', () => ({
  forgetPortForwardsOfRemovedEnvironments: async () => {},
  registerRuntimeEnvironmentPortForwardHandlers: vi.fn()
}))
vi.mock('./catalog/runtime-environment-session-reconcile', () => ({
  reconcileOrphanedRuntimeSessions: vi.fn()
}))
vi.mock('./catalog/runtime-environment-catalog-broadcast', () => ({
  publishRuntimeEnvironmentCatalogChanged: vi.fn()
}))
// The Electron-bound browser host runtime, reduced to the release step Settings' Remove awaits.
vi.mock(
  '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime',
  async () => {
    const state =
      await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state')
    state.registerPairedRuntimeBrowserClientHostPageQuery(() => false)
    return {
      retirePairedRuntimeBrowserClientHostEnvironment: async () => {
        if (browserRelease.fail) {
          throw new Error('browser release failed')
        }
        return true
      }
    }
  }
)

import { startRemovedServerFixture } from './catalog/removed-server.test-fixture'
import {
  invalidateRuntimeEnvironmentTransport,
  registerRuntimeEnvironmentHandlers
} from './runtime-environments'
import { onRuntimeEnvironmentTransportPublished } from './connections/runtime-environment-transport-publication'

const userDataPath = mkdtempSync(join(tmpdir(), 'orca-removed-desktop-'))
getPathMock.mockReturnValue(userDataPath)
let fixture: Awaited<ReturnType<typeof startRemovedServerFixture>>
const settings = { activeRuntimeEnvironmentId: null }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration on this path reads only these three; every handler that would use more is mocked above
const store = {
  getSettings: () => settings,
  updateSettings: () => settings,
  getSshTargets: () => []
} as unknown as Store

// One turn of the event loop, so pending continuations have run.
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
// The shared setup resets the app environment before each test; this suite's paths live here.
const useUserDataPath = (): void => installFakeAppEnvironment({ getPath: () => userDataPath })
// The saved list as `orca environment rm` and re-pairing leave it, written from outside the app.
const saved = new Map<string, number | undefined>()
const write = (): void =>
  fixture.save([...saved].map(([id, pairingRevision]) => ({ id, pairingRevision })))
const remove = (id: string): void => {
  saved.delete(id)
  write()
}
// One more registry change and the pass it starts, so anything a later pass would do has happened.
let nudges = 0
const nudge = async (): Promise<void> => {
  const before = reads.settled
  saved.set(`nudge-${++nudges}`, undefined)
  write()
  await vi.waitFor(() => expect(reads.settled).toBeGreaterThan(before), { timeout: 5_000 })
  await nextTurn()
}

beforeAll(async () => {
  useUserDataPath()
  fixture = await startRemovedServerFixture(userDataPath)
  // Loads the browser runtime stand-in, as opening a paired browser page would.
  await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
  for (const id of [fixture.keptId, 'gone', 'late', 'same']) {
    saved.set(id, undefined)
  }
  write()
  await registerRuntimeEnvironmentHandlers(store, () => null)
})
beforeEach(useUserDataPath)
afterAll(() => {
  fixture.close()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('desktop: a server removed outside Settings stops redialing', () => {
  it('retires the removed server and leaves the saved one connected', async () => {
    fixture.dial(fixture.keptId)
    fixture.dial('gone')
    await vi.waitFor(() => expect(fixture.held().has('gone')).toBe(true), { timeout: 5_000 })

    remove('gone')

    await vi.waitFor(() => expect(fixture.held().has('gone')).toBe(false), { timeout: 5_000 })
    await nudge()
    expect(fixture.held().has(fixture.keptId)).toBe(true)
  })

  it('retires a transport that publishes after the removal scan, with no further write', async () => {
    const before = reads.settled
    remove('late')
    await vi.waitFor(() => expect(reads.settled).toBeGreaterThan(before), { timeout: 5_000 })
    await vi.waitFor(() => expect(fixture.held().has('late')).toBe(false), { timeout: 5_000 })

    // A caller that resolved `late` before the write opens its socket only now.
    fixture.dial('late')

    await vi.waitFor(() => expect(fixture.held().has('late')).toBe(false), { timeout: 5_000 })
  })

  it('keeps the fresh socket of a server re-added under the same id', async () => {
    fixture.dial('same')
    remove('same')
    await vi.waitFor(() => expect(fixture.held().has('same')).toBe(false), { timeout: 5_000 })
    saved.set('same', 2)
    write()
    await nudge()

    // Opened, a later pass runs, then used again: a live cached socket is reused and publishes once.
    let published = 0
    const stop = onRuntimeEnvironmentTransportPublished((environmentId) => {
      published += environmentId === 'same' ? 1 : 0
    })
    fixture.dial('same')
    await nudge()
    fixture.dial('same')
    await nextTurn()
    stop()

    expect(published).toBe(1)
    expect(fixture.held().has('same')).toBe(true)
  })

  it('does not cut short callers awaiting a re-pair when the browser host release fails', async () => {
    // Re-pairing, SSH access changes and managed updates await this after their change is saved.
    browserRelease.fail = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(invalidateRuntimeEnvironmentTransport(fixture.keptId)).resolves.toBeUndefined()

    expect(warn).toHaveBeenCalledWith(
      '[runtime-environments] browser client host retirement failed:',
      expect.any(Error)
    )
    warn.mockRestore()
    browserRelease.fail = false
  })
})
