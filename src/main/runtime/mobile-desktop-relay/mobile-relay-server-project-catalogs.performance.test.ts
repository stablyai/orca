// STA-25461 (regression from #62004) & STA-25510 (regression from #62238): windowless
// mobileRelay.projectSections must never block on slow paired-server catalog fetches, must bound
// cold watch setup inside the four-worker catalog queue, must avoid steady-state environment
// registry listings, and must not fan out 4 * N catalog RPCs on every 60 s phone poll while watched
// servers are quiet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'
import { MOBILE_PROJECT_SECTIONS_METHODS } from '../rpc/methods/mobile-delivery/mobile-project-sections'
import { publishMobileProjectSections } from '../sidebar-inputs/catalog/mobile-project-sections-snapshot'
import type { RpcContext } from '../rpc/core'
import {
  createProjectCatalogTestHosts,
  makeTestGroup,
  makeTestRepo
} from './mobile-relay-server-project-catalogs.test-fixture'

function makeHarness(serverIds: readonly string[] = ['remote-1', 'remote-2']) {
  let liveWindowId: number | null = null
  let reposChangedCalls = 0
  const fake = createProjectCatalogTestHosts(serverIds)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the relay catalog surface is exercised.
  const hosts = fake.hosts as unknown as MobileDesktopRelayHosts
  const relayCatalog = new MobileRelayHostCatalog({
    hosts,
    serverRows: new OnDemandServerWorktreeRows(hosts),
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null,
    now: () => Date.now()
  })
  const store = {
    parts: {},
    getRepos: () => [makeTestRepo('local-repo', '')],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getSshTargets: () => [],
    getProjectHostSetups: () => [],
    getProjects: () => [],
    onStateWritten: () => () => {},
    onUIChanged: () => () => {},
    getUI: () => ({ manualRepoOrder: [], projectOrderBy: 'manual' as const })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
  const context = {
    runtime: {
      parts: {
        host: {
          peekStore: () => store
        },
        window: {
          isAuthoritativeWindowLive: (windowId: number | null) =>
            liveWindowId !== null && (windowId === null || windowId === liveWindowId)
        },
        events: {
          notifyReposChangedForRemoteClients: () => {
            reposChangedCalls += 1
          }
        }
      }
    },
    mobileRelayHosts: relayCatalog
  } as unknown as RpcContext
  const handler = MOBILE_PROJECT_SECTIONS_METHODS[0]!.handler
  return {
    fake,
    relayCatalog,
    readSections: () => handler(undefined, context),
    setLiveWindowId: (id: number | null) => {
      liveWindowId = id
    },
    counts: () => ({ ...fake.counts(), reposChangedCalls })
  }
}

describe('windowless mobileRelay.projectSections performance contract (STA-25461)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    publishMobileProjectSections(
      { repos: [], projects: [], setups: [], projectOrderBy: 'manual', projectGroups: [] },
      999
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('answers immediately without waiting on slow paired servers and avoids RPC/registry fan-out across quiet 60s polls', async () => {
    const harness = makeHarness()
    const slowGate = Promise.withResolvers<void>()
    harness.fake.serverGates.set('remote-2', slowGate)

    // Cold windowless read must resolve immediately without advancing timers (no 1.5 s cold wait).
    const coldPromise = harness.readSections()
    await vi.advanceTimersByTimeAsync(0)
    const cold = await Promise.race([coldPromise, Promise.resolve('blocked' as const)])
    expect(cold).not.toBe('blocked')
    if (cold === 'blocked') {
      return
    }
    expect(cold.catalog).not.toBeNull()
    expect(harness.counts().listCalls).toBe(1)

    // Watches emit initial ready; remote-2 finishes within the batch coalesce window -> 1 reposChanged for both servers.
    harness.fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    harness.fake.watches.get('remote-2')?.callbacks.onChange({ catalog: true })
    slowGate.resolve()
    await vi.advanceTimersByTimeAsync(60)
    expect(harness.counts()).toEqual({ listCalls: 1, rpcCalls: 8, reposChangedCalls: 1 })

    const warmed = await harness.readSections()
    expect(warmed.catalog?.repos.map((r) => r.id)).toEqual(['local-repo', 'repo-1', 'repo-2'])
    expect(warmed.catalog?.projectGroups?.map((g) => g.id)).toEqual(['group-1', 'group-2'])

    // First 60 s poll runs one watch-covered verification pass (since cold fetches started pre-ready).
    vi.advanceTimersByTime(60_000)
    await harness.readSections()
    await vi.advanceTimersByTimeAsync(60)
    expect(harness.counts()).toEqual({ listCalls: 1, rpcCalls: 16, reposChangedCalls: 1 })

    // Subsequent 60 s polls + healthy status probes + repeated hidden-host probes while watch-covered and quiet:
    // zero extra catalog RPCs and zero extra registry listings (after one initial check for an unknown host).
    harness.fake.emitStatus({ environmentId: 'hidden-wsl', inContact: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.counts().listCalls).toBe(2)
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(60_000)
      harness.fake.emitStatus({ environmentId: 'remote-1', inContact: true })
      harness.fake.emitStatus({ environmentId: 'remote-2', inContact: true })
      harness.fake.emitStatus({ environmentId: 'hidden-wsl', inContact: true })
      const poll = await harness.readSections()
      expect(poll.catalog?.repos.map((r) => r.id)).toEqual(['local-repo', 'repo-1', 'repo-2'])
    }
    expect(harness.counts()).toEqual({ listCalls: 2, rpcCalls: 16, reposChangedCalls: 1 })

    // A catalog change on remote-1 refreshes ONLY remote-1 (+4 RPCs, 0 listCalls) and pushes once.
    harness.fake.serverRepos.set('remote-1', [
      makeTestRepo('repo-1', 'group-1'),
      makeTestRepo('repo-1b', 'group-1')
    ])
    harness.fake.watches.get('remote-1')?.callbacks.onChange({ catalog: true })
    await vi.advanceTimersByTimeAsync(60)
    expect(harness.counts()).toEqual({ listCalls: 2, rpcCalls: 20, reposChangedCalls: 2 })
    expect((await harness.readSections()).catalog?.repos.map((r) => r.id)).toEqual([
      'local-repo',
      'repo-1',
      'repo-1b',
      'repo-2'
    ])

    // Once a desktop window opens and publishes, windowless watches close and no more RPCs run.
    harness.setLiveWindowId(42)
    publishMobileProjectSections(
      {
        repos: [makeTestRepo('window-repo', 'window-group')],
        projects: [],
        setups: [],
        projectOrderBy: 'manual',
        projectGroups: [makeTestGroup('window-group', 'Window Group')]
      },
      42
    )
    expect((await harness.readSections()).catalog?.repos.map((r) => r.id)).toEqual(['window-repo'])
    expect(harness.fake.watches.get('remote-1')?.closed).toBe(true)
    expect(harness.fake.watches.get('remote-2')?.closed).toBe(true)
    expect(harness.counts()).toEqual({ listCalls: 2, rpcCalls: 20, reposChangedCalls: 2 })

    harness.relayCatalog.disposeProjectCatalogs()
  })

  it('bounds cold watch setup inside the four-worker catalog queue across many paired servers (STA-25510)', async () => {
    const serverIds = Array.from({ length: 10 }, (_, i) => `remote-${i + 1}`)
    const harness = makeHarness(serverIds)
    const originalWatchChanges = harness.fake.hosts.watchChanges
    let inFlightWatchOpens = 0
    let peakConcurrentWatchOpens = 0
    let totalWatchOpens = 0
    const watchGates = new Map<string, PromiseWithResolvers<void>>()

    for (const id of serverIds) {
      harness.fake.serverGates.set(id, Promise.withResolvers<void>())
      watchGates.set(id, Promise.withResolvers<void>())
    }
    harness.fake.hosts.watchChanges = async (host, expected, callbacks) => {
      totalWatchOpens += 1
      inFlightWatchOpens += 1
      peakConcurrentWatchOpens = Math.max(peakConcurrentWatchOpens, inFlightWatchOpens)
      try {
        await watchGates.get(host.environmentId)?.promise
        return await originalWatchChanges(host, expected, callbacks)
      } finally {
        inFlightWatchOpens -= 1
      }
    }

    // Cold read must not open all 10 watches outside the 4-worker queue.
    const cold = await harness.readSections()
    expect(cold.catalog).not.toBeNull()
    expect(totalWatchOpens).toBe(4)
    expect(peakConcurrentWatchOpens).toBe(4)

    // Release the first 4 watches and fetches -> next 4 workers start, never exceeding 4 concurrent.
    for (const id of serverIds.slice(0, 4)) {
      watchGates.get(id)?.resolve()
      harness.fake.serverGates.get(id)?.resolve()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(totalWatchOpens).toBe(8)
    expect(peakConcurrentWatchOpens).toBe(4)

    // Release remaining servers and confirm all 10 finish with peak watch concurrency still 4.
    for (const id of serverIds.slice(4)) {
      watchGates.get(id)?.resolve()
      harness.fake.serverGates.get(id)?.resolve()
    }
    await vi.advanceTimersByTimeAsync(350)
    expect(totalWatchOpens).toBe(10)
    expect(peakConcurrentWatchOpens).toBe(4)

    const warmed = await harness.readSections()
    expect(warmed.catalog?.repos.map((r) => r.id)).toHaveLength(11)

    harness.relayCatalog.disposeProjectCatalogs()
  })
})
