import { describe, expect, it, vi } from 'vitest'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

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
    const initial = {
      id: 'rt-1',
      status: 'running',
      cleanupStatus: 'pending'
    } as unknown as EphemeralVmRuntimeRecord
    const cleaned = {
      id: 'rt-1',
      status: 'cleaned',
      cleanupStatus: 'disabled'
    } as unknown as EphemeralVmRuntimeRecord

    listRuntimesMock.mockReturnValueOnce([initial]).mockReturnValueOnce([cleaned])
    getRecipeContextMock.mockRejectedValueOnce(new Error('repo removed'))

    const result = await cleanupOwnedEphemeralVmRuntime({} as never, '/tmp/user-data', 'rt-1')

    expect(result).toEqual(cleaned)
    expect(updateStatusMock).not.toHaveBeenCalled()
  })
})
