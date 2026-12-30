import { expect, it, vi } from 'vitest'
import { listRemoteOrcadFolderCatalog } from '../../managed-server/migration/linking/orcad-server-folder-workspaces'
import { listRemoteOrcadRepositories } from '../../managed-server/migration/linking/orcad-server-repositories'
import { orcadMigrationDestinationFor } from '../../managed-server/lifecycle/orcad-runtime-conversion-wiring'
import { connectWslMoveHost } from './wsl-move-host-wiring'

const saved = {
  id: 'wsl:Ubuntu',
  name: 'Ubuntu',
  runtimeId: 'stopped-server',
  orcadDeployment: {}
}

vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({
    recordForEnvironment: async () => ({}),
    getStatuses: () => [],
    connect: async () => {}
  })
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => saved
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-wsl-host-store', () => ({
  findWslHostDeployment: async () => null
}))
vi.mock('#shared/remote-runtime/host-catalog/runtime-environments', async (original) => ({
  ...(await original<object>()),
  getPreferredPairingOffer: () => ({})
}))
vi.mock('#shared/remote-runtime/pairing/pairing', () => ({
  encodePairingOffer: () => 'code'
}))
vi.mock('../../runtime/environments/status/runtime-environment-status-probe', () => ({
  getRuntimeEnvironmentStatus: async () => ({
    ok: true,
    result: { runtimeId: 'started-server', capabilities: [] }
  })
}))
vi.mock('../../browser/hub/browser-hub-loader', () => ({
  loadBrowserHub: async () => ({ activeBrowserRoutePartitionOrcaProfileId: () => null })
}))
vi.mock('../../managed-server/lifecycle/orcad-runtime-conversion-wiring', () => ({
  orcadMigrationDestinationFor: vi.fn()
}))
vi.mock('../../managed-server/migration/linking/orcad-server-repositories', () => ({
  listRemoteOrcadRepositories: vi.fn(async () => [])
}))
vi.mock('../../managed-server/migration/linking/orcad-server-folder-workspaces', () => ({
  listRemoteOrcadFolderCatalog: vi.fn(async () => ({ folderWorkspaces: [] }))
}))

it('expects the server that answered, not the one the host ran before this connect', async () => {
  const host = await connectWslMoveHost('/data', 'Ubuntu', 'user')
  if (!host || host === 'no-answer') {
    throw new Error('expected a host')
  }
  await host.readHolding()

  const answered = expect.objectContaining({ expectedRuntimeId: 'started-server' })
  expect(listRemoteOrcadRepositories).toHaveBeenCalledWith('code', answered)
  expect(listRemoteOrcadFolderCatalog).toHaveBeenCalledWith('code', answered)
  expect(orcadMigrationDestinationFor).toHaveBeenCalledWith(
    expect.objectContaining({ runtimeId: 'started-server' }),
    expect.any(Function)
  )
})
