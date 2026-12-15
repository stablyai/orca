// A relayed WSL host folded into its direct pairing still routes new work by its own id: a project
// set up through the relay is set up under the relayed id, so a saved default must not follow the
// fold to the direct id, where no setup matches and the work falls through to another host.
import { afterEach, describe, expect, it } from 'vitest'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { indexExecutionHostsById } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { executionHostRouteId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { resolveWorkspaceCreationTarget } from './project-host-workspace-target'

const WINDOWS = 'env-windows'
const DIRECT = 'env-wsl-direct'
const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: WINDOWS,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const RELAYED_HOST = toRuntimeExecutionHostId(RELAYED)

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
  path: `/src/${id}`,
  displayName: 'orca',
  badgeColor: '#666666',
  addedAt: 1,
  executionHostId
})
const setup = (id: string, repoId: string, hostId: ExecutionHostId): ProjectHostSetup => ({
  id,
  projectId: 'orca',
  hostId,
  repoId,
  path: `/src/${repoId}`,
  displayName: 'orca',
  setupState: 'ready',
  setupMethod: 'imported-existing-folder',
  createdAt: 1,
  updatedAt: 1
})
const project: Project = {
  id: 'orca',
  displayName: 'orca',
  badgeColor: '#111111',
  sourceRepoIds: ['repo-local', 'repo-relayed'],
  createdAt: 1,
  updatedAt: 1
}

afterEach(() => setRelayedWslHosts([]))

describe('a saved default on a relayed WSL host folded into its direct pairing', () => {
  it('still creates new work on the setup made through the relay, not on this computer', () => {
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
    const hostOptions = buildExecutionHostRegistry({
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
    const hostsById = indexExecutionHostsById(hostOptions)
    // The fold is active: the relayed row stands under the direct pairing's.
    expect(hostsById.get(RELAYED_HOST)?.id).toBe(toRuntimeExecutionHostId(DIRECT))

    const preferredHostId = executionHostRouteId(hostsById, RELAYED_HOST)
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [
        repo('repo-local', LOCAL_EXECUTION_HOST_ID),
        repo('repo-relayed', RELAYED_HOST)
      ],
      projects: [project],
      projectHostSetups: [
        setup('setup-local', 'repo-local', LOCAL_EXECUTION_HOST_ID),
        setup('setup-relayed', 'repo-relayed', RELAYED_HOST)
      ],
      activeRepoId: 'repo-local',
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId,
      actionableHostIds: new Set(hostOptions.map((host) => host.id))
    })
    expect(result.status === 'ready' && result.target.projectHostSetupId).toBe('setup-relayed')
  })
})
