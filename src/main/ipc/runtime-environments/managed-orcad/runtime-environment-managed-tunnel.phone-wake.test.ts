// E9: a phone-relayed request prepared as background (its client tagged it a poll) reaches the WSL
// host's phone gate as 'never', so the gate never wakes an idle-stopped host for it; the same
// request untagged keeps its wake class.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireRunningWithoutStart: vi.fn(async () => {})
}))

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_userDataPath: string, id: string) => ({
    id,
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
  })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind', () => ({
  classifyRuntimeEnvironmentHost: () => ({ kind: 'wsl' })
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({ assertWslHostReachable: () => {} }))
vi.mock('./runtime-environment-recipe-vm-wake', () => ({
  prepareRecipeVm: async () => ({ wokenPairingRevision: null })
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostPhoneGate: () => ({ requireRunningWithoutStart: mocks.requireRunningWithoutStart }),
  getWslHostService: () => null
}))

import { prepareManagedRuntimeRequest } from './runtime-environment-managed-tunnel'

const PHONE = { wslStart: 'never' as const }

beforeEach(() => mocks.requireRunningWithoutStart.mockClear())

describe('a phone-relayed request to a WSL host', () => {
  it('never wakes it when its client tagged the request a poll', async () => {
    await prepareManagedRuntimeRequest('/tmp', 'wsl-1', { ...PHONE, background: true }, 'repo.list')
    expect(mocks.requireRunningWithoutStart).toHaveBeenCalledWith('wsl-1', 'never', undefined)
  })

  it('keeps a person’s untagged call free to wake it', async () => {
    await prepareManagedRuntimeRequest('/tmp', 'wsl-1', PHONE, 'repo.list')
    expect(mocks.requireRunningWithoutStart).toHaveBeenCalledWith('wsl-1', 'call', undefined)
  })

  it('words a refusal for another computer when a paired desktop client asked', async () => {
    await prepareManagedRuntimeRequest(
      '/tmp',
      'wsl-1',
      { ...PHONE, audience: 'computer' },
      'repo.list'
    )
    expect(mocks.requireRunningWithoutStart).toHaveBeenCalledWith('wsl-1', 'call', 'computer')
  })
})
