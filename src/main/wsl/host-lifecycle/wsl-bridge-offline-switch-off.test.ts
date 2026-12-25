// Decision 4 with the bridge offline: the WSL hosts switch off means no host is connected. Turning
// it off mid-run disconnects live hosts, and runtime calls are refused even for a host that was
// Ready. Also a folder workspace's background launch scope refuses with the offline kind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ConnectionRecord from './wsl-host-connection-record'

const records = vi.hoisted(() => [
  { environmentId: 'wsl-ubuntu', distro: 'Ubuntu' },
  { environmentId: 'wsl-debian', distro: 'Debian' }
])
vi.mock('./wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  readWslHostRecordsQuietly: async () => records
}))
const probe = vi.hoisted(() => vi.fn(async () => 'running' as const))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWslDistroRunningState: probe
}))

const { WslHostService } = await import('./wsl-host-service')
const { ensureWslHostForRuntimeCall } = await import('./wsl-host-runtime-call')
const { WSL_HOSTS_DISABLED_MESSAGE } = await import('./wsl-host-add-admission')
const { OrcaRuntimeService } = await import('../../runtime/orca-runtime')
const { partialRuntimeStore, storeFolderWorkspace } =
  await import('../../runtime/construction/test-context/runtime-store-partial-fixture')
const { noteWslBridgeOffline, resetWslBridgeOfflineForTests, setWslBridgeOfflineProjectRoots } =
  await import('./wsl-bridge-offline')
const { WslBridgeOfflineError } = await import('../filesystem/wsl-unc-access-gate')

const deps = {
  isEnabled: () => false,
  hasServerFiles: () => true,
  userDataPath: () => '/tmp',
  publish: vi.fn()
}
const connector = {
  get: (distro: string) => (distro === 'Ubuntu' ? {} : null),
  disconnect: vi.fn(async () => {}),
  reachability: vi.fn(async () => 'available' as const)
}
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

/** A runtime call for a host that already reached Ready this session. */
const runtimeCall = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the call reads only these port members.
  ensureWslHostForRuntimeCall('wsl-ubuntu', {
    record: records[0],
    connector,
    deps,
    removing: new Set(),
    parked: new Set(),
    isVisible: () => true,
    readyGeneration: () => 1
  } as never)

describe('the WSL hosts switch off once the bridge is offline', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    noteWslBridgeOffline(true)
    vi.clearAllMocks()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('refuses a runtime call for a host that was Ready, before its connected early return', async () => {
    await expect(runtimeCall()).rejects.toThrow(WSL_HOSTS_DISABLED_MESSAGE)
    expect(connector.reachability).not.toHaveBeenCalled()
    noteWslBridgeOffline(false)
    // Today (gate off): the switch governs new work only, and a connected host answers.
    await expect(runtimeCall()).resolves.toBeUndefined()
  })

  it('disconnects and closes every saved host when the switch turns off mid-run, and only then', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch-off path uses only these members.
    const service = new WslHostService(deps as never)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    service.attach(connector as never)
    await service.enabledChanged(true)
    expect(connector.disconnect).not.toHaveBeenCalled()
    await service.enabledChanged(false)
    // Every host's liveness watch stops (no reconnect after a drop), and every saved host shows
    // closed, the unconnected one (Debian) included.
    expect(connector.disconnect.mock.calls).toEqual([['Ubuntu'], ['Debian']])
    expect(deps.publish.mock.calls.map(([status]) => [status.environmentId, status.state])).toEqual(
      [
        ['wsl-ubuntu', 'closed'],
        ['wsl-debian', 'closed']
      ]
    )
    vi.clearAllMocks()
    noteWslBridgeOffline(false)
    // Today (gate off): saved hosts keep serving with the switch off.
    await service.enabledChanged(false)
    expect(connector.disconnect).not.toHaveBeenCalled()
  })
})

describe("a folder workspace's background launch scope", () => {
  const FOLDER = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes'
  class Probe extends OrcaRuntimeService {
    scope(selector: string) {
      return this.workspaceSelection.folderLaunchScope(selector)
    }
  }

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => [FOLDER])
    noteWslBridgeOffline(true)
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('refuses with the offline kind, not a hold that offers Start', async () => {
    const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'g', folderPath: FOLDER })
    const runtime = new Probe(
      partialRuntimeStore({
        getProjectGroups: () => [],
        getFolderWorkspaces: () => [workspace],
        getFolderWorkspace: () => workspace
      })
    )
    await expect(runtime.scope('folder:ws')).rejects.toBeInstanceOf(WslBridgeOfflineError)
    expect(probe).not.toHaveBeenCalled()
  })
})
