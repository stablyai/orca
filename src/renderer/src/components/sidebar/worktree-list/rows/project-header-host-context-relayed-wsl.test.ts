// One project loaded through both routes to a WSL host (relayed by its Windows desktop, and
// directly) shows two same-named project headers; the label that tells the routes apart stays,
// though the host rows fold into one.
import { afterEach, describe, expect, it } from 'vitest'
import { buildExecutionHostRegistry } from '../../../../../../shared/execution-host/execution-host-registry'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getProjectHeaderHostContexts } from './project-header-host-context'

const WINDOWS = 'env-windows'
const DIRECT = 'env-wsl-direct'
const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: WINDOWS,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const RELAYED_HOST = toRuntimeExecutionHostId(RELAYED)
const DIRECT_HOST = toRuntimeExecutionHostId(DIRECT)

const verified = (environmentId: string, installationId: string, runtimeId: string) =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fold reads only these fields.
    status: {
      runtimeId,
      capabilities: [],
      hostDescriptor: { installationId }
    } as unknown as RuntimeStatus,
    verification: 'verified',
    transport: 'ready'
  })

const repo = (id: string, executionHostId: ExecutionHostId): Repo => ({
  id,
  path: '/home/dev/orca',
  displayName: 'orca',
  badgeColor: '#666666',
  addedAt: 1,
  executionHostId
})
const header = (target: Repo): HostSectionRow =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host contexts read only these header fields.
  ({
    type: 'header',
    key: `repo:${target.id}`,
    label: 'orca',
    count: 1,
    icon: { kind: 'project' },
    repo: target
  }) as unknown as HostSectionRow

afterEach(() => setRelayedWslHosts([]))

describe('project header host labels for a WSL host reached two ways', () => {
  it('names each route when one project is loaded through both', () => {
    setRelayedWslHosts([
      {
        environmentId: RELAYED,
        pairedEnvironmentId: WINDOWS,
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        installationId: INSTALLATION,
        runtimeId: 'rt-wsl'
      }
    ])
    const hosts = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [
        { id: WINDOWS, name: 'Windows PC' },
        { id: DIRECT, name: 'Ubuntu (direct)' }
      ],
      runtimeStatusByEnvironmentId: new Map([
        [WINDOWS, verified(WINDOWS, '99999999-2222-4333-8444-555555555555', 'rt-win')],
        [DIRECT, verified(DIRECT, INSTALLATION, 'rt-wsl')]
      ])
    })
    const viaRelay = repo('repo-relayed', RELAYED_HOST)
    const viaDirect = repo('repo-direct', DIRECT_HOST)
    const contexts = getProjectHeaderHostContexts({
      rows: [header(viaRelay), header(viaDirect)],
      hosts,
      repoMap: new Map([
        [viaRelay.id, viaRelay],
        [viaDirect.id, viaDirect]
      ])
    })
    const relayed = contexts.get(`repo:${viaRelay.id}`)
    const direct = contexts.get(`repo:${viaDirect.id}`)
    expect(relayed?.hostId).toBe(RELAYED_HOST)
    expect(direct?.hostId).toBe(DIRECT_HOST)
    const relayedRow = hosts.find((host) => host.id === RELAYED_HOST)
    expect(relayed?.label).toBe(relayedRow?.label)
    expect(`${relayed?.label} ${relayed?.detail}`).not.toBe(`${direct?.label} ${direct?.detail}`)
  })
})
