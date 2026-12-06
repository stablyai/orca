import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { registerRecipeVmWaker } from '../../../runtime/workspaces/sleep/recipe-vm-waker-registry'
import { WorkspaceSleepCoordinator } from '../../../runtime/workspaces/sleep/workspace-sleep-runtime'
import { createRuntimeEnvironmentMobileRelayHosts } from '../mobile-relay/runtime-environment-mobile-relay-hosts'
import { JIRA_MOBILE_SETUP } from '../../../../shared/work-items/jira-mobile-setup'
import {
  recipeVmServerState,
  requireJiraEnvironmentAvailable
} from './runtime-environment-recipe-vm-wake'

const { readVm, resolveEnvironment, prepareTunnel } = vi.hoisted(() => ({
  readVm: vi.fn(),
  resolveEnvironment: vi.fn(),
  prepareTunnel: vi.fn()
}))
const environment = { id: 'fake-server', source: 'ephemeral-vm' as const, pairingRevision: 1 }
const worktreeId = 'fake-repo::/fake-workspace'
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment,
  listEnvironments: async () => [{ id: 'fake-server', source: 'ephemeral-vm' }]
}))
vi.mock(
  '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep',
  () => ({
    findEnvironmentEphemeralVmRuntime: readVm,
    isEphemeralVmSuspended: () => false
  })
)
vi.mock('../catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/fake'
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-tunnel', () => ({
  ensureOrcadManagedTunnel: prepareTunnel
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-serving-verify', () => ({
  verifyOrcadManagedServing: async () => ({ state: 'serving' })
}))
vi.mock('../../../managed-server/lifecycle/orcad-managed-update-on-restore', () => ({
  updateManagedOrcadOnRestore: async () => {}
}))

function keepPendingSleep() {
  const lifecycle = new WorkspaceLifecycleQueue()
  const suspend = vi.fn(async () => {})
  const stopped = { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true as const }
  const sleeps = new WorkspaceSleepCoordinator({
    workspaceLifecycle: lifecycle,
    workspaceSleepPlatform: {
      callEnvironment: async () => ({
        id: 'fixture',
        ok: true,
        result: stopped,
        _meta: { runtimeId: 'fake-runtime' }
      }),
      ownsVm: () => true,
      suspendVm: suspend,
      acceptWake: () => ({ sshHeld: false, sshUserDisconnects: 0 }),
      resumeVm: async () => null
    },
    listRepos: () => [],
    showManagedWorktree: async () => ({ id: worktreeId, repoId: 'fake-repo' }),
    listTerminals: async () => [],
    sleepTerminalsForWorktree: async () => stopped,
    ensureStructuredAgentSessionHost: async () => {},
    notifyWorkspaceSleep: () => {},
    wakeRecordsForWorktree: () => [],
    resumeSleptWorkspaceAgents: async () => {},
    ensureRestoredPaneStarted: async () => null,
    wakeWindowHibernatedAgents: () => {}
  })
  registerRecipeVmWaker({
    state: sleeps.vmState.bind(sleeps),
    noteOpened: sleeps.noteReopened.bind(sleeps),
    holdOpen: sleeps.holdOpen.bind(sleeps),
    openEnvironment: async () => 'up'
  })
  const held = Promise.withResolvers<void>()
  void lifecycle.submit(workspaceLifecycleKey('local', worktreeId), {
    kind: 'close',
    run: () => held.promise
  })
  const sleep = sleeps.sleep({
    targets: [{ worktreeId, terminalHost: { kind: 'self' }, chatHosts: [] }]
  })
  return { sleep, release: held.resolve, suspend }
}

afterEach(() => {
  registerRecipeVmWaker(null)
  vi.resetAllMocks()
})

it.each(['jira', 'workspace'] as const)(
  'preserves the production Sleep semantics for %s',
  async (kind) => {
    resolveEnvironment.mockResolvedValue(environment)
    readVm.mockReturnValue({ workspaceId: worktreeId })
    const { sleep, release, suspend } = keepPendingSleep()
    try {
      const result =
        kind === 'jira'
          ? requireJiraEnvironmentAvailable('/fake', environment.id, 1)
          : recipeVmServerState('/fake', environment.id)
      await expect(result).resolves.toBe(kind === 'jira' ? undefined : 'up')
    } finally {
      release()
      await sleep
    }
    expect(suspend).toHaveBeenCalledTimes(kind === 'jira' ? 1 : 0)
  }
)

it('refuses a cold Jira link when preparation replaces its pairing or VM authority', async () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()
  const { sleep, release } = keepPendingSleep()
  try {
    readVm.mockReturnValue({ workspaceId: worktreeId })
    resolveEnvironment
      .mockResolvedValueOnce(environment)
      .mockResolvedValueOnce({ ...environment, pairingRevision: 2 })
    await expect(hosts.resolve(environment.id, JIRA_MOBILE_SETUP)).rejects.toThrow(
      'server pairing changed'
    )
    resolveEnvironment.mockResolvedValue(environment)
    prepareTunnel.mockImplementationOnce(async () => {
      registerRecipeVmWaker(null)
    })
    await expect(hosts.resolve(environment.id, JIRA_MOBILE_SETUP)).rejects.toMatchObject({
      code: 'remote_runtime_unavailable'
    })
  } finally {
    release()
    await sleep
  }
})

it('refuses unavailable resolution before reading VM state', async () => {
  resolveEnvironment.mockRejectedValue(new Error('Fake catalog unavailable'))
  await expect(requireJiraEnvironmentAvailable('/fake', 'fake-server', 1)).rejects.toThrow(
    'Fake catalog unavailable'
  )
  expect(readVm).not.toHaveBeenCalled()
})
