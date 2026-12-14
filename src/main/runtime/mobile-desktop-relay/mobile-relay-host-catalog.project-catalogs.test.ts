import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileRelayServerProjectCatalogs } from './mobile-relay-server-project-catalogs'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'
import {
  createProjectCatalogTestHosts,
  makeTestGroup,
  makeTestRepo
} from './mobile-relay-server-project-catalogs.test-fixture'

describe('MobileRelayServerProjectCatalogs', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('warms in background, covers pre-ready & dropped watches, retains cache across idle, and blocks stale re-pair overwrites', async () => {
    const fake = createProjectCatalogTestHosts(['remote-1'])
    let notified = 0
    const catalogs = new MobileRelayServerProjectCatalogs(
      fake.hosts,
      () => new Map(),
      () => Date.now()
    )

    // Cold read returns immediately, warms in background, and notifies once populated.
    expect(await catalogs.read(() => void (notified += 1))).toEqual([])
    await vi.advanceTimersByTimeAsync(60)
    expect(notified).toBe(1)

    const initial = await catalogs.read()
    expect(
      initial.map((c) => [c.hostId, c.projectGroups[0]?.id, c.repos[0]?.projectGroupId])
    ).toEqual([['runtime:remote-1', 'group-1', 'group-1']])
    expect((await catalogs.read())[0]).toBe(initial[0])

    // Pre-ready race: a change before the watch became ready is still picked up on the first TTL refresh.
    fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    fake.serverRepos.set('remote-1', [
      makeTestRepo('repo-1', 'group-1'),
      makeTestRepo('repo-pre', 'group-1')
    ])
    vi.advanceTimersByTime(60_000)
    await catalogs.read()
    await vi.advanceTimersByTimeAsync(60)
    expect((await catalogs.read())[0]?.repos.map((r) => r.id)).toEqual(['repo-1', 'repo-pre'])

    // Silent watch drop (watch.current() === false without onClose) triggers refresh on the very next read.
    fake.watches.get('remote-1')!.current = false
    fake.serverRepos.set('remote-1', [makeTestRepo('repo-after-drop', 'group-1')])
    await catalogs.read()
    await vi.advanceTimersByTimeAsync(60)
    expect((await catalogs.read())[0]?.repos.map((r) => r.id)).toEqual(['repo-after-drop'])

    // Idle teardown (3 min) closes watches but retains cached server catalogs so resuming phones never blank out.
    vi.advanceTimersByTime(3 * 60_000)
    expect(fake.watches.get('remote-1')?.closed).toBe(true)
    const resumed = await catalogs.read()
    expect(resumed[0]?.repos.map((r) => r.id)).toEqual(['repo-after-drop'])

    // Superseded fence fetch settling after a newer pairing committed must not overwrite the newer catalog.
    await vi.advanceTimersByTimeAsync(60)
    const staleArrived = Promise.withResolvers<void>()
    const staleGate = Promise.withResolvers<void>()
    fake.serverArrivals.set('remote-1', staleArrived.resolve)
    fake.serverGates.set('remote-1', staleGate)
    fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    await staleArrived.promise
    fake.serverArrivals.delete('remote-1')
    fake.serverGates.delete('remote-1')

    // Re-pair to revision 2 and populate new catalog while revision 1 fetch is still pending.
    fake.pairingRevisions.set('remote-1', 2)
    fake.serverRepos.set('remote-1', [makeTestRepo('repo-rev2', 'group-1')])
    fake.emitRetired('remote-1')
    await catalogs.read()
    await vi.advanceTimersByTimeAsync(60)
    expect((await catalogs.read())[0]?.repos.map((r) => r.id)).toEqual(['repo-rev2'])

    // Release the stale rev-1 fetch; rev-2 must remain intact.
    fake.serverRepos.set('remote-1', [makeTestRepo('repo-stale-rev1', 'group-1')])
    staleGate.resolve()
    await vi.advanceTimersByTimeAsync(60)
    expect((await catalogs.read())[0]?.repos.map((r) => r.id)).toEqual(['repo-rev2'])

    // A hung fetch aborts at SERVER_FETCH_TIMEOUT_MS and releases its worker slot.
    const hungGate = Promise.withResolvers<void>()
    fake.serverGates.set('remote-1', hungGate)
    fake.abortSignals.length = 0
    fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    await vi.advanceTimersByTimeAsync(SERVER_FETCH_TIMEOUT_MS + 10)
    expect(fake.abortSignals.some((signal) => signal.aborted)).toBe(true)
    fake.serverGates.delete('remote-1')

    catalogs.dispose()
  })

  it('retries partial projectGroup.list failures on TTL and clears idle cache on pause', async () => {
    const fake = createProjectCatalogTestHosts(['remote-1'])
    const catalogs = new MobileRelayServerProjectCatalogs(
      fake.hosts,
      () => new Map(),
      () => Date.now()
    )

    // Cold read + watch ready; fail projectGroup.list on the first watch-covered refresh.
    await catalogs.read()
    await vi.advanceTimersByTimeAsync(60)
    fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })

    fake.failMethods.add('remote-1:projectGroup.list')
    fake.serverGroups.set('remote-1', [])
    vi.advanceTimersByTime(60_000)
    await catalogs.read()
    await vi.advanceTimersByTimeAsync(60)

    // Group read now recovers; because the prior read was partial, the next TTL poll retries and picks it up.
    fake.failMethods.delete('remote-1:projectGroup.list')
    fake.serverGroups.set('remote-1', [makeTestGroup('group-recovered', 'Recovered')])
    vi.advanceTimersByTime(60_000)
    await catalogs.read()
    await vi.advanceTimersByTimeAsync(60)
    expect((await catalogs.read())[0]?.projectGroups.map((g) => g.id)).toEqual(['group-recovered'])

    // Going idle retains cache, then pause() clears it so a newer window snapshot is not overridden.
    vi.advanceTimersByTime(3 * 60_000)
    catalogs.pause()
    expect(await catalogs.read()).toEqual([])

    catalogs.dispose()
  })
})
