// E9: a phone-relayed request prepared as background (its client tagged it a poll) reaches the WSL
// host's phone gate as 'never', so the gate never wakes an idle-stopped host for it; the same
// request untagged keeps its wake class.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireRunningWithoutStart: vi.fn(async () => {}),
  gateMissing: false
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
  getWslHostPhoneGate: () =>
    mocks.gateMissing ? null : { requireRunningWithoutStart: mocks.requireRunningWithoutStart },
  getWslHostService: () => null
}))

import { prepareManagedRuntimeRequest } from './runtime-environment-managed-tunnel'

const PHONE = { wslStart: 'never' as const }

beforeEach(() => {
  mocks.requireRunningWithoutStart.mockClear()
  mocks.gateMissing = false
})

describe('a phone-relayed request to a WSL host', () => {
  it('never wakes it when its client tagged the request a poll', async () => {
    await prepareManagedRuntimeRequest('/tmp', 'wsl-1', { ...PHONE, background: true }, 'repo.list')
    expect(mocks.requireRunningWithoutStart).toHaveBeenCalledWith(
      'wsl-1',
      'never',
      undefined,
      false
    )
  })

  it('keeps a person’s untagged call free to wake it', async () => {
    await prepareManagedRuntimeRequest('/tmp', 'wsl-1', PHONE, 'repo.list')
    expect(mocks.requireRunningWithoutStart).toHaveBeenCalledWith('wsl-1', 'call', undefined, false)
  })

  it('passes on that a paired desktop client’s person asked, and who to word a refusal for', async () => {
    await prepareManagedRuntimeRequest(
      '/tmp',
      'wsl-1',
      { ...PHONE, audience: 'computer', personAsked: true },
      'repo.list'
    )
    expect(mocks.requireRunningWithoutStart).toHaveBeenCalledWith('wsl-1', 'call', 'computer', true)
  })

  it('words its refusal for a desktop client when this process has no gate', async () => {
    mocks.gateMissing = true
    await expect(
      prepareManagedRuntimeRequest('/tmp', 'wsl-1', { ...PHONE, audience: 'computer' }, 'repo.list')
    ).rejects.toThrow(/isn’t available from this computer right now/)
  })
})
