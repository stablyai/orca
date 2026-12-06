import { afterEach, expect, it, vi } from 'vitest'
import { registerRecipeVmWaker } from '../../../runtime/workspaces/sleep/recipe-vm-waker-registry'
import {
  requireJiraEnvironmentAvailable,
  requireJiraRecipeVmAvailable
} from './runtime-environment-recipe-vm-wake'
import type { RecipeVmState } from '../../../runtime/workspaces/sleep/recipe-vm-operations'

const { readVm, resolveEnvironment } = vi.hoisted(() => ({
  readVm: vi.fn(),
  resolveEnvironment: vi.fn()
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment
}))
vi.mock(
  '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep',
  () => ({
    findEnvironmentEphemeralVmRuntime: readVm,
    isEphemeralVmSuspended: () => false
  })
)

afterEach(() => {
  registerRecipeVmWaker(null)
  readVm.mockReset()
  resolveEnvironment.mockReset()
})

it('refuses unavailable resolution before reading VM state', async () => {
  resolveEnvironment.mockRejectedValue(new Error('Fake catalog unavailable'))
  await expect(requireJiraEnvironmentAvailable('/fake', 'fake-server', 1)).rejects.toThrow(
    'Fake catalog unavailable'
  )
  expect(readVm).not.toHaveBeenCalled()
})

it('reads a recipe VM without superseding a pending Sleep', () => {
  readVm.mockReturnValue({ workspaceId: 'fake-workspace' })
  let state: RecipeVmState = 'up'
  let sleepQueued = true
  registerRecipeVmWaker({
    state: () => state,
    noteOpened: () => {
      sleepQueued = false
    },
    openEnvironment: async () => {
      throw new Error('Jira must never open the environment')
    },
    holdOpen: async () => {
      throw new Error('Jira must never open the workspace')
    }
  })
  const environment = { id: 'fake-server', source: 'ephemeral-vm' as const }
  expect(() => requireJiraRecipeVmAvailable('/fake', environment)).not.toThrow()
  expect(sleepQueued).toBe(true)
  for (const unavailable of ['asleep', 'waking'] as const) {
    state = unavailable
    expect(() => requireJiraRecipeVmAvailable('/fake', environment)).toThrow(
      expect.objectContaining({ code: `runtime_environment_${unavailable}` })
    )
  }
  readVm.mockReturnValue(undefined)
  expect(() => requireJiraRecipeVmAvailable('/fake', environment)).toThrow(
    expect.objectContaining({ code: 'remote_runtime_unavailable' })
  )
})
