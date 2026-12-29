import { afterEach, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { cleanupEphemeralVmRuntimesForDeleted } from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import {
  capturePairedRemoval,
  captureRemovalCheckout
} from './host-qualified-worktree-removal-completion'

const A = 'repo::/workspace/a'
const B = 'repo::/workspace/b'
const HOST = toRuntimeExecutionHostId('vm-server')

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each<[string, Partial<PublicKnownRuntimeEnvironment>]>([
  ['a paired recipe server', { source: 'ephemeral-vm' }],
  [
    'a server managed over the VM SSH target',
    {
      orcadDeployment: {
        sshTargetId: 'runtime-ssh-vm',
        sshTargetGeneration: 1,
        localPort: 41000,
        remotePort: 6768
      }
    }
  ]
])('cleans up a VM handed over while its next workspace was being deleted: %s', async (_, kind) => {
  const record = { id: 'vm', workspaceId: A, runtimeEnvironmentId: 'vm-server' }
  const cleaned: string[] = []
  vi.stubGlobal('window', {
    api: {
      ephemeralVm: {
        listRuntimes: async () => [{ ...record }],
        cleanup: async ({ runtimeId }: { runtimeId: string }) => {
          cleaned.push(runtimeId)
          return record
        }
      }
    }
  })
  const server: PublicKnownRuntimeEnvironment = {
    id: 'vm-server',
    name: 'VM',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: 'ws',
    ...kind
  }
  const store = createTestStore()
  seedStore(store, { runtimeEnvironments: [server] })
  replaceRuntimeEnvironmentRevisions([server])

  const removal = await capturePairedRemoval(
    store.getState,
    { kind: 'environment', environmentId: server.id },
    HOST,
    captureRemovalCheckout(store.getState, B, HOST),
    false
  )
  record.workspaceId = B
  await cleanupEphemeralVmRuntimesForDeleted({
    paired: removal?.vmCleanup,
    deletedWorkspace: { workspaceId: B, desktopWorktrees: () => [] },
    hostScopedWorkspaces: [{ workspaceId: B, executionHostId: HOST }]
  })

  expect(cleaned).toEqual(['vm'])
})
