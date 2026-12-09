import { describe, expect, it } from 'vitest'
import { createProjectGroup } from '../../../shared/project/groups/project-groups'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

const REMOTE_GROUP = {
  ...createProjectGroup({ name: 'Group A', createdFrom: 'manual', tabOrder: 0, now: 1 }),
  id: 'group-a'
}

function makeListing(pairingRevision: number): MobileDesktopRelayListing {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
  const status = {
    checkedAt: 1,
    status: {
      runtimeId: 'rt-1',
      capabilities: ['mobile.delegatedDevices.v1'],
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
    }
  } as unknown as RuntimeEnvironmentStatus
  return {
    environments: [{ id: 'remote-1', name: 'Remote', pairingRevision, runtimeId: 'rt-1' }],
    statusByEnvironmentId: new Map([['remote-1', status]]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
}

describe('MobileRelayHostCatalog.projectCatalogs', () => {
  it('fetches paired server catalogs, reuses warm refs with 1 list, and drops stale re-pair data', async () => {
    let pairingRevision = 1
    let clock = 1_000
    let listCalls = 0
    let gate: { promise: Promise<void>; arrived: () => void } | null = null
    let failCalls = false
    const repo = {
      id: 'repo-a',
      path: '/srv/repo-a',
      displayName: 'repo-a',
      badgeColor: '#fff',
      addedAt: 1,
      projectGroupId: 'group-a'
    }
    const hosts: MobileDesktopRelayHosts = {
      list: async () => ((listCalls += 1), makeListing(pairingRevision)),
      resolve: async () => null,
      call: async (_host, method) => {
        if (method === 'repo.list' && gate) {
          gate.arrived()
          await gate.promise
        }
        if (failCalls) {
          throw new Error('pairing_fence_mismatch')
        }
        const result =
          method === 'repo.list'
            ? { repos: [repo] }
            : method === 'projectGroup.list'
              ? { groups: [REMOTE_GROUP] }
              : { projects: [], setups: [] }
        return { id: method, ok: true as const, _meta: { runtimeId: 'rt-1' }, result }
      },
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {},
      onStatusChanged: () => () => {},
      watchChanges: () => ({ close: () => {}, current: () => false })
    }
    const catalog = new MobileRelayHostCatalog({
      hosts,
      serverRows: new OnDemandServerWorktreeRows(hosts),
      hostLabelOverrides: () => new Map(),
      getWorkspaceSession: () => null,
      now: () => clock
    })

    const initial = await catalog.projectCatalogs()
    expect(
      initial.map((c) => [c.hostId, c.projectGroups[0]?.id, c.repos[0]?.projectGroupId])
    ).toEqual([['runtime:remote-1', 'group-a', 'group-a']])
    expect(listCalls).toBe(2)

    // Warm read skips fetch and second hosts.list(), preserving catalog identity.
    expect((await catalog.projectCatalogs())[0]).toBe(initial[0])
    expect(listCalls).toBe(3)

    // Expired unchanged re-fetch preserves previous catalog identity so downstream caches stay warm.
    clock += 60_000
    expect((await catalog.projectCatalogs())[0]).toBe(initial[0])
    expect(listCalls).toBe(5)

    const runMidRepair = async (shouldFail: boolean) => {
      clock += 60_000
      failCalls = shouldFail
      const arrived = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      gate = { promise: release.promise, arrived: arrived.resolve }
      const pending = catalog.projectCatalogs()
      await arrived.promise
      pairingRevision += 1
      release.resolve()
      gate = null
      expect(await pending).toEqual([])
    }

    // Both rejecting and succeeding late replies across re-pair must discard stale data.
    await runMidRepair(true)
    await runMidRepair(false)
  })
})
