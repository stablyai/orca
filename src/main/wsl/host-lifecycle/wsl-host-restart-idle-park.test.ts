// @orca-isolated-worker -- vi.mock replaces the host records the service reads and writes.
// A stopped host whose distro restarts with nothing visible ends idle, as after an idle stop: not parked.
import { expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnector } from './wsl-host-connector-contract'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import { WslHostService } from './wsl-host-service'
import type * as ConnectionRecord from './wsl-host-connection-record'

vi.mock('./wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  saveWslHostConnection: async () => {},
  readWslHostRecordsQuietly: async (): Promise<WslHostDeploymentRecord[]> => [
    {
      kind: 'wsl',
      distro: 'Ubuntu',
      localPort: 1,
      remotePort: 2,
      environmentId: 'wsl:ubuntu',
      createdAt: 1
    }
  ]
}))

it('lets a call reconnect a host that went idle after its stopped distro restarted', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
  const connect = vi.fn(async () => ({}) as WslOrcadConnection)
  const created = new WslHostService({
    userDataPath: () => '/profile',
    isEnabled: () => true,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    deferUntilRunning: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a reconnect reads
  created.attach({
    get: () => null,
    isSettling: () => false,
    // The distro runs again; orcad is not up yet.
    reachability: async () => 'unreachable',
    connect
  } as unknown as WslHostConnector)
  await created.handleConnectionChange('Ubuntu', null, {
    state: 'distro-stopped',
    terminals: 'exited',
    recovering: false
  })
  await created.handleConnectionChange('Ubuntu', null, { state: 'idle', terminals: 'unverifiable' })
  created.setVisibleWork(['wsl:ubuntu'])
  await created.ensureForRuntimeCall('wsl:ubuntu')
  expect(connect).toHaveBeenCalledWith('Ubuntu', { noBoot: true, background: true })
})
