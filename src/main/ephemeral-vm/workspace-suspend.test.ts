import { expect, it, vi } from 'vitest'
import { Store } from '../persistence/loading-store/store'
import { suspendEphemeralVmWorkspace } from './workspace-suspend'
import { disconnectRuntimeOwnedSshTarget } from './runtime-ssh'

vi.mock('electron', () => ({ app: { getPath: () => '/fixture' } }))
vi.mock('#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-runtime', () => ({
  findWorkspaceEphemeralVmRuntime: () => ({
    id: 'vm',
    status: 'suspended',
    connectionMode: 'ssh',
    sshTargetId: 'ssh'
  })
}))
vi.mock('../ipc/ephemeral-vm/ephemeral-vm-recipe-context', () => ({
  getRuntimeRecipeContext: async () => ({ repoPath: '/fixture', recipe: {} })
}))
vi.mock('./runtime-service', () => ({
  suspendEphemeralVmRuntime: async () => ({ ok: true, skipped: true })
}))
vi.mock('./runtime-ssh', () => ({ disconnectRuntimeOwnedSshTarget: vi.fn() }))

it('does not count a previous suspended status as proof of a skipped recovery', async () => {
  const store = new Store({ serializedState: '{}' })
  await expect(suspendEphemeralVmWorkspace(store, 'workspace', vi.fn())).rejects.toThrow(
    'workspace_vm_suspend_unconfirmed'
  )
  await expect(suspendEphemeralVmWorkspace(store, 'workspace')).resolves.toBeUndefined()
  expect(disconnectRuntimeOwnedSshTarget).not.toHaveBeenCalled()
})
