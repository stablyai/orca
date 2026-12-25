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
  reads: { started: 0, settled: 0 },
  browserRelease: { fail: false, count: 0 }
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
    ) => {
      reads.started += 1
      return actual.readSavedRuntimeEnvironmentIds(...args).then((saved) => {
        reads.settled += 1
        return saved
      })
    }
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
    state.registerPairedRuntimeBrowserClientHostAccess({
      hostsPage: () => false,
      retireEnvironment: async () => {
        browserRelease.count += 1
        if (browserRelease.fail) {
          throw new Error('browser release failed')
        }
        return true
      }
    })
    return {}
  }
)

import { startRemovedServerFixture } from './catalog/removed-server.test-fixture'
import { reconcileOrphanedRuntimeSessions } from './catalog/runtime-environment-session-reconcile'
import {
  invalidateRuntimeEnvironmentTransport,
  registerRuntimeEnvironmentHandlers
} from './runtime-environments'
import { onRuntimeEnvironmentTransportPublished } from './connections/runtime-environment-transport-publication'
import { bindPairedTeammateView } from '../../../shared/remote-runtime/pairing/paired-teammate-views'
import {
  NO_SHARED_HOSTS,
  setSharedHosts
} from '../../../shared/remote-runtime/pairing/shared-host-keys'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../shared/workspace/identity/teammate-view-owner-name'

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
// Settles once a removal pass that started after this call has finished. A socket for a server
// that was never saved publishes, and only a completed pass retires it. Passes run one at a time,
// and a pass already reading when this starts may retire the first one from its older snapshot,
// so the second is opened only after that: the pass that retires it read the registry after now.
// A registry read alone is no proof (the session cleanup reads too).
let sentinels = 0
const afterPasses = async (): Promise<void> => {
  for (let i = 0; i < 2; i++) {
    const sentinel = `sentinel-${++sentinels}`
    fixture.dial(sentinel)
    await vi.waitFor(() => expect(fixture.held().has(sentinel)).toBe(false), { timeout: 5_000 })
  }
}
// Applies `change` in one registry write and settles once a removal pass has acted on that write.
const writeAndScan = async (change: () => void = () => {}): Promise<void> => {
  change()
  write()
  await afterPasses()
}

// Opened, a later pass runs, then used again: a live cached socket is reused and publishes once.
const expectStaysConnected = async (id: string): Promise<void> => {
  let published = 0
  const stop = onRuntimeEnvironmentTransportPublished((environmentId) => {
    published += environmentId === id ? 1 : 0
  })
  fixture.dial(id)
  await writeAndScan()
  fixture.dial(id)
  await nextTurn()
  stop()
  expect(published).toBe(1)
  expect(fixture.held().has(id)).toBe(true)
}
// A teammate's workspace viewed through one of this computer's paired servers.
const viewThrough = (hostId: string, folderWorkspaceId: string): string => {
  const view = personWorkspaceKey({ folderWorkspaceId, botId: 'bot', accountId: 'account' })
  bindPairedTeammateView(view, hostId)
  return teammateViewOwner(view)
}

beforeAll(async () => {
  useUserDataPath()
  fixture = await startRemovedServerFixture(userDataPath)
  // Loads the browser runtime stand-in, as opening a paired browser page would.
  await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
  for (const id of [fixture.keptId, 'gone', 'late', 'same', 'viewed', 'readd']) {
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
    await writeAndScan()
    expect(fixture.held().has(fixture.keptId)).toBe(true)
  })

  it('retires a transport that publishes after the removal scan, with no further write', async () => {
    await writeAndScan(() => saved.delete('late'))
    expect(fixture.held().has('late')).toBe(false)
    // The watch's own event for that write has fired (only its callback runs the session cleanup,
    // and that cleanup has now read the list without `late`), and the pass it started is over.
    await vi.waitFor(
      () =>
        expect(
          vi
            .mocked(reconcileOrphanedRuntimeSessions)
            .mock.calls.some(([, known]) => known !== null && !known.has('late'))
        ).toBe(true),
      { timeout: 5_000 }
    )
    await afterPasses()

    // A caller that resolved `late` before the write opens its socket only now. No registry event
    // or pass is pending, so only the publication can start the pass that retires it.
    fixture.dial('late')
    expect(fixture.held().has('late')).toBe(true)

    await vi.waitFor(() => expect(fixture.held().has('late')).toBe(false), { timeout: 5_000 })
  })

  it('keeps the fresh socket of a server re-added under the same id', async () => {
    fixture.dial('same')
    remove('same')
    await vi.waitFor(() => expect(fixture.held().has('same')).toBe(false), { timeout: 5_000 })
    await writeAndScan(() => saved.set('same', 2))
    // Wait for the registry watch to open status for the re-added server before asserting socket reuse.
    await vi.waitFor(() => expect(fixture.held().has('same')).toBe(true), { timeout: 5_000 })

    await expectStaysConnected('same')
  })

  it('keeps a same-id re-add written while the kept shares are still loading', async () => {
    fixture.dial('readd')
    await vi.waitFor(() => expect(fixture.held().has('readd')).toBe(true), { timeout: 5_000 })
    let sharesLoaded = (): void => {}
    const loading = new Promise<void>((resolve) => (sharesLoaded = resolve))
    setSharedHosts({ ...NO_SHARED_HOSTS, ready: () => loading })
    let republished = 0
    const stop = onRuntimeEnvironmentTransportPublished((environmentId) => {
      republished += environmentId === 'readd' ? 1 : 0
    })
    try {
      // Removed, then re-added under the same id, both while the shares load. No scan can finish
      // while they load, so these waits only prove each write reached the watch (its session
      // cleanup read settles); the scan after loading is proved by the sentinel.
      // A pass a late watch event started (Linux reports one write as truncate + write) may be past
      // the old shares' gate; its saved-list read must land before the removal, not after it.
      await vi.waitFor(() => expect(reads.settled).toBe(reads.started), { timeout: 5_000 })
      let before = reads.settled
      remove('readd')
      await vi.waitFor(() => expect(reads.settled).toBeGreaterThan(before), { timeout: 5_000 })
      before = reads.settled
      saved.set('readd', 2)
      write()
      await vi.waitFor(() => expect(reads.settled).toBeGreaterThan(before), { timeout: 5_000 })

      sharesLoaded()
      await writeAndScan()
      fixture.dial('readd')
      await nextTurn()

      // The socket opened before the re-add was never torn down, so using it publishes nothing.
      expect(republished).toBe(0)
      expect(fixture.held().has('readd')).toBe(true)
    } finally {
      // Released even when an assertion failed, so no later test waits on the shares.
      sharesLoaded()
      stop()
      setSharedHosts(NO_SHARED_HOSTS)
    }
  })

  it('keeps a teammate view of a kept server, which holds connections under its own id', async () => {
    await expectStaysConnected(viewThrough(fixture.keptId, 'kept-view'))
  })

  it('retires a teammate view once the server it reaches is removed', async () => {
    const view = viewThrough('viewed', 'removed-view')
    fixture.dial(view)
    await vi.waitFor(() => expect(fixture.held().has(view)).toBe(true), { timeout: 5_000 })

    remove('viewed')

    await vi.waitFor(() => expect(fixture.held().has(view)).toBe(false), { timeout: 5_000 })
  })

  it('keeps an agent shared with this computer, which is never a saved server', async () => {
    setSharedHosts({ ...NO_SHARED_HOSTS, keptEnvironmentIds: () => ['shared-agent'] })
    try {
      await expectStaysConnected('shared-agent')
    } finally {
      setSharedHosts(NO_SHARED_HOSTS)
    }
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

  it('queues browser retirement with client retirement and leaves later leases alone on Retry', async () => {
    const before = browserRelease.count
    let clientsRetired = false
    const markClientsRetired = () => {
      clientsRetired = true
    }
    const first = invalidateRuntimeEnvironmentTransport(fixture.keptId, {
      clientsRetired,
      markClientsRetired
    })
    expect(browserRelease.count).toBe(before + 1)
    await first
    await invalidateRuntimeEnvironmentTransport(fixture.keptId, {
      clientsRetired,
      markClientsRetired
    })
    expect(browserRelease.count).toBe(before + 1)
  })
})
