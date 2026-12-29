import { beforeEach, describe, expect, it, vi } from 'vitest'

const listEnvironments = vi.hoisted(() => vi.fn())

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments
}))
vi.mock('../../runtime/environments/connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../../runtime/environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: () => undefined
}))

import { createDesktopPluginPairedRuntimeHosts } from './plugin-paired-runtime-desktop-hosts'

describe('createDesktopPluginPairedRuntimeHosts list', () => {
  const server = { id: 'env-server' }
  const wslHost = { id: 'env-wsl', orcadDeployment: { kind: 'wsl' } }

  beforeEach(() => {
    listEnvironments.mockReset().mockResolvedValue([server, wslHost])
  })

  it('leaves every WSL host to the WSL running-state check', async () => {
    const hosts = await createDesktopPluginPairedRuntimeHosts('/user-data').list()
    expect(hosts).toEqual([{ environmentId: 'env-server', offline: false }])
  })
})
