import { describe, expect, it, vi } from 'vitest'
import { RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE } from '../../../shared/remote-runtime/recipe-vm-wake'
import { prepareRecipeVmEnvironmentCall } from './recipe-vm-wake-gate'

const { environment } = vi.hoisted(() => ({ environment: { id: 'env-1', name: 'build-box' } }))

vi.mock('./environments', () => ({
  resolveEnvironment: async () => environment
}))
vi.mock('../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep', () => ({
  findEnvironmentEphemeralVmRuntime: () => ({ status: 'suspended', workspaceId: 'workspace-1' }),
  isEphemeralVmSuspended: () => true
}))

describe('recipe VM asleep hint', () => {
  it('keeps the environment on the worktree activate follow-up command', async () => {
    await expect(
      prepareRecipeVmEnvironmentCall('/unused', 'env-1', 'worktree.ps')
    ).rejects.toMatchObject({
      code: RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
      message: expect.stringContaining(
        '`orca worktree activate --worktree <selector> --environment build-box`'
      )
    })
  })
})
