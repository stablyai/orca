// A Mac paired with a Windows desktop and, directly, with that desktop's WSL host, while both links
// are live, so the relayed copy folds into the direct pairing's row. One project is set up on this
// computer and, through the relay, on the WSL host; the saved default host is the relayed id.
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AppState } from '@/store/types'

const WINDOWS = 'env-windows'
const DIRECT = 'env-wsl-direct'
const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: WINDOWS,
  hostEnvironmentId: 'wsl:Ubuntu'
})
export const RELAYED_HOST = toRuntimeExecutionHostId(RELAYED)
export const DIRECT_HOST = toRuntimeExecutionHostId(DIRECT)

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

/** Both links live: the fold is active. */
export const foldedStatuses = () =>
  new Map([
    [WINDOWS, verified(WINDOWS, '99999999-2222-4333-8444-555555555555', 'rt-win')],
    [DIRECT, verified(DIRECT, INSTALLATION, 'rt-wsl')]
  ])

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

/** Seeds the relayed host list and returns the store fields for this setup. */
export function relayedWslDefaultHostState(): Partial<AppState> {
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
  return {
    repos: [repo('repo-local', LOCAL_EXECUTION_HOST_ID), repo('repo-relayed', RELAYED_HOST)],
    projects: [project],
    projectHostSetups: [
      setup('setup-local', 'repo-local', LOCAL_EXECUTION_HOST_ID),
      setup('setup-relayed', 'repo-relayed', RELAYED_HOST)
    ],
    activeRepoId: 'repo-local',
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    workspaceHostScope: 'all',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests read only these environments' ids and names.
    runtimeEnvironments: [
      { id: WINDOWS, name: 'Windows PC' },
      { id: DIRECT, name: 'Ubuntu (direct)' }
    ] as unknown as AppState['runtimeEnvironments'],
    settings: { ...getDefaultSettings('/home/test'), defaultWorktreeHostId: RELAYED_HOST }
  }
}
