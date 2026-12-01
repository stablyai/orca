import { beforeEach, describe, expect, it, vi } from 'vitest'

const listEnvironments = vi.hoisted(() => vi.fn())
const gatedOff = vi.hoisted(() => vi.fn())

vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  isGatedOffWslHost: gatedOff
}))
vi.mock(
  '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect',
  () => ({ isRuntimeEnvironmentManuallyDisconnected: () => false })
)
vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({ getRuntimeEnvironmentStatusSnapshot: () => undefined })
)

import { createDesktopPluginPairedRuntimeHosts } from './plugin-paired-runtime-desktop-hosts'

describe('createDesktopPluginPairedRuntimeHosts list', () => {
  const server = { id: 'env-server' }
  const wslHost = { id: 'env-wsl', orcadDeployment: { kind: 'wsl' } }

  beforeEach(() => {
    listEnvironments.mockReset().mockResolvedValue([server, wslHost])
    gatedOff.mockReset()
  })

  it('lists a WSL host that is not gated off like a paired server', async () => {
    gatedOff.mockReturnValue(false)
    const hosts = await createDesktopPluginPairedRuntimeHosts('/user-data').list()
    expect(hosts).toEqual([
      { environmentId: 'env-server', offline: false },
      { environmentId: 'env-wsl', offline: false }
    ])
  })

  it('leaves out a WSL host that is gated off for this launch', async () => {
    gatedOff.mockImplementation((environment: { id: string }) => environment.id === 'env-wsl')
    const hosts = await createDesktopPluginPairedRuntimeHosts('/user-data').list()
    expect(hosts).toEqual([{ environmentId: 'env-server', offline: false }])
  })
})
