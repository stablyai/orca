import { beforeEach, expect, it, vi } from 'vitest'

const listEnvironments = vi.hoisted(() => vi.fn())
const gatedOff = vi.hoisted(() => vi.fn())

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  isGatedOffWslHost: gatedOff
}))
vi.mock('../../runtime/environments/connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../../runtime/environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: () => undefined
}))

import { createDesktopPluginPairedRuntimeHosts } from './plugin-paired-runtime-desktop-hosts'

beforeEach(() => {
  listEnvironments
    .mockReset()
    .mockResolvedValue([
      { id: 'paired-server' },
      { id: 'wsl:Ubuntu', orcadDeployment: { kind: 'wsl' } }
    ])
  gatedOff.mockReset().mockReturnValue(false)
})

it('lists an enabled WSL runtime beside paired servers', async () => {
  await expect(createDesktopPluginPairedRuntimeHosts('/profile').list()).resolves.toEqual([
    { environmentId: 'paired-server', offline: false },
    { environmentId: 'wsl:Ubuntu', offline: false }
  ])
})

it('leaves out a WSL runtime gated off for this launch', async () => {
  gatedOff.mockImplementation((environment: { id: string }) => environment.id === 'wsl:Ubuntu')
  await expect(createDesktopPluginPairedRuntimeHosts('/profile').list()).resolves.toEqual([
    { environmentId: 'paired-server', offline: false }
  ])
})
