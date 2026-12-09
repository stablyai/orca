import { describe, expect, it, vi } from 'vitest'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

const REMOTE_GROUP: ProjectGroup = {
  id: 'group-a',
  name: 'Group A',
  parentPath: null,
  connectionId: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}

function makeListing(pairingRevision: number): MobileDesktopRelayListing {
  return {
    environments: [{ id: 'remote-1', name: 'Remote', pairingRevision, runtimeId: 'rt-1' }],
    statusByEnvironmentId: new Map([
      [
        'remote-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
        {
          checkedAt: 1,
          status: {
            runtimeId: 'rt-1',
            capabilities: ['mobile.delegatedDevices.v1'],
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
          }
        } as unknown as RuntimeEnvironmentStatus
      ]
    ]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
}

describe('MobileRelayHostCatalog.projectCatalogs', () => {
  it('fetches paired server catalogs and drops stale cache/replies across re-pairing', async () => {
    let pairingRevision = 1
    let clock = 1_000
    let gate: { promise: Promise<void>; arrived: () => void; release: () => void } | null = null
    let failCalls = false

    const call: MobileDesktopRelayHosts['call'] = vi.fn(async (_host, method) => {
      if (method === 'repo.list' && gate) {
        gate.arrived()
        await gate.promise
      }
      if (failCalls) {
        throw new Error('pairing_fence_mismatch')
      }
      if (method === 'repo.list') {
        return {
          id: 'rpc-1',
          ok: true as const,
          _meta: { runtimeId: 'rt-1' },
          result: {
            repos: [
              {
                id: 'repo-a',
                path: '/srv/repo-a',
                displayName: 'repo-a',
                badgeColor: '#fff',
                addedAt: 1,
                projectGroupId: 'group-a'
              }
            ]
          }
        }
      }
      if (method === 'projectGroup.list') {
        return {
          id: 'rpc-2',
          ok: true as const,
          _meta: { runtimeId: 'rt-1' },
          result: { groups: [REMOTE_GROUP] }
        }
      }
      return {
        id: 'rpc-3',
        ok: true as const,
        _meta: { runtimeId: 'rt-1' },
        result: { projects: [], setups: [] }
      }
    })

    const hosts: MobileDesktopRelayHosts = {
      list: async () => makeListing(pairingRevision),
      resolve: async () => null,
      call,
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

    const runMidRepair = async (shouldFail: boolean) => {
      clock += 60_000
      failCalls = shouldFail
      let resolveArrived!: () => void
      const arrived = new Promise<void>((r) => {
        resolveArrived = r
      })
      let release!: () => void
      const promise = new Promise<void>((r) => {
        release = r
      })
      gate = { promise, arrived: resolveArrived, release }
      const pending = catalog.projectCatalogs()
      await arrived
      pairingRevision += 1
      release()
      gate = null
      expect(await pending).toEqual([])
    }

    // Both a rejecting refresh and a succeeding late reply across re-pair must discard stale data.
    await runMidRepair(true)
    await runMidRepair(false)
  })
})
