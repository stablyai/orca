import { describe, expect, it } from 'vitest'
import { createProjectGroup } from '../../../shared/project/groups/project-groups'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayServerProjectCatalogs } from './mobile-relay-server-project-catalogs'

const REMOTE_GROUP = {
  ...createProjectGroup({ name: 'Group A', createdFrom: 'manual', tabOrder: 0, now: 1 }),
  id: 'group-a'
}

const HEALTHY_STATUS = {
  checkedAt: 1,
  status: {
    runtimeId: 'rt-1',
    capabilities: ['mobile.delegatedDevices.v1'],
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
} as unknown as RuntimeEnvironmentStatus

const makeListing = (pairingRevision: number): MobileDesktopRelayListing => ({
  environments: [{ id: 'remote-1', name: 'Remote', pairingRevision, runtimeId: 'rt-1' }],
  statusByEnvironmentId: new Map([['remote-1', HEALTHY_STATUS]]),
  sshTargetLabels: new Map(),
  sshConnectionStates: new Map()
})

describe('MobileRelayServerProjectCatalogs', () => {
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
    const hosts: Pick<MobileDesktopRelayHosts, 'list' | 'call'> = {
      list: async () => ((listCalls += 1), makeListing(pairingRevision)),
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
      }
    }
    const getClock = () => clock
    const catalogs = new MobileRelayServerProjectCatalogs(hosts, () => new Map(), getClock)

    const initial = await catalogs.read()
    expect(
      initial.map((c) => [c.hostId, c.projectGroups[0]?.id, c.repos[0]?.projectGroupId])
    ).toEqual([['runtime:remote-1', 'group-a', 'group-a']])
    expect([listCalls, (await catalogs.read())[0] === initial[0], listCalls]).toEqual([2, true, 3])
    clock += 60_000
    expect([(await catalogs.read())[0] === initial[0], listCalls]).toEqual([true, 5])

    for (const shouldFail of [true, false]) {
      clock += 60_000
      failCalls = shouldFail
      const arrived = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      gate = { promise: release.promise, arrived: arrived.resolve }
      const pending = catalogs.read()
      await arrived.promise
      pairingRevision += 1
      release.resolve()
      gate = null
      expect(await pending).toEqual([])
    }
  })
})
