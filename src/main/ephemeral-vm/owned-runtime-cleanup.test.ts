import { describe, expect, it, vi } from 'vitest'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { Store } from '../persistence/loading-store/store'

const { listRuntimesMock, updateStatusMock, getRecipeContextMock } = vi.hoisted(() => ({
  listRuntimesMock: vi.fn<() => EphemeralVmRuntimeRecord[]>(),
  updateStatusMock: vi.fn(),
  getRecipeContextMock: vi.fn()
}))

vi.mock('../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store', () => ({
  listEphemeralVmRuntimes: listRuntimesMock,
  updateEphemeralVmRuntimeStatus: updateStatusMock
}))
vi.mock('../ipc/ephemeral-vm/ephemeral-vm-recipe-context', () => ({
  getRuntimeRecipeContext: getRecipeContextMock
}))
vi.mock('./runtime-environment-release', () => ({
  releaseEphemeralVmRuntimeEnvironments: vi.fn(async () => {})
}))
vi.mock('./runtime-ssh-cleanup', () => ({
  removeEphemeralVmRuntimeSshTarget: vi.fn(async ({ runtime }) => runtime)
}))
vi.mock('./runtime-ssh', () => ({
  removeRuntimeOwnedSshTarget: vi.fn(async () => {})
}))
vi.mock('./runtime-provisioning-persistence', () => ({
  isEphemeralVmProvisionLive: () => false
}))

import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'

describe('cleanupOwnedEphemeralVmRuntime', () => {
  it('preserves a concurrent cleaned/disabled runtime when recipe lookup rejects', async () => {
    const initial: EphemeralVmRuntimeRecord = {
      id: 'rt-1',
      recipeId: 'dev',
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1,
      updatedAt: 1
    }
    const cleaned: EphemeralVmRuntimeRecord = {
      ...initial,
      status: 'cleaned',
      cleanupStatus: 'disabled',
      updatedAt: 2
    }

    listRuntimesMock.mockReturnValueOnce([initial]).mockReturnValueOnce([cleaned])
    getRecipeContextMock.mockRejectedValueOnce(new Error('repo removed'))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getRuntimeRecipeContext is mocked so store methods are never called.
    const unusedStore = {} as Store
    const result = await cleanupOwnedEphemeralVmRuntime(unusedStore, '/tmp/user-data', 'rt-1')

    expect(result).toEqual(cleaned)
    expect(updateStatusMock).not.toHaveBeenCalled()
  })
})
