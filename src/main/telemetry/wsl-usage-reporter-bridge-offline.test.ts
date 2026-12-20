// The daily WSL snapshot carries this run's bridge offline state, read where the reporter gathers.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../wsl/discovery/wsl-distro-registry-id', () => ({
  readWslDistroRegistrations: async () => []
}))
vi.mock('../wsl/host-lifecycle/wsl-host-distro-list', () => ({
  listWslHostDistros: async () => []
}))
vi.mock('../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => {
    throw new Error('no registry here')
  },
  WINDOWS_REG_SZ: 1
}))

const { gatherWslUsageSnapshotInput } = await import('./wsl-usage-reporter')
const { noteWslBridgeOfflineAtLaunch, resetWslBridgeOfflineRolloutForTests } =
  await import('../wsl/host-lifecycle/wsl-bridge-offline-rollout')
const { resetWslBridgeOfflineForTests } = await import('../wsl/host-lifecycle/wsl-bridge-offline')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineRolloutForTests()
  resetWslBridgeOfflineForTests()
})

describe('the WSL usage snapshot input', () => {
  it('reports the bridge offline state', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const store = {
      getRepos: () => [],
      getProjects: () => [],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getHostRepoCatalogSnapshots: () => ({}),
      getSettings: () => ({})
    }
    noteWslBridgeOfflineAtLaunch({ qa: true })
    expect((await gatherWslUsageSnapshotInput(store, '/tmp')).bridgeOfflineState).toBe('on')
    noteWslBridgeOfflineAtLaunch({ percent: 0 })
    expect((await gatherWslUsageSnapshotInput(store, '/tmp')).bridgeOfflineState).toBe('off')
  })
})
