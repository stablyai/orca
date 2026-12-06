// @orca-isolated-worker -- vi.mock replaces the host records the service reads.
// With "WSL distros as hosts" off, a launch restore (or a switch) onto a saved host never connects it.
import { expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnector } from './wsl-host-connector-contract'
import { WslHostService } from './wsl-host-service'
import type * as ConnectionRecord from './wsl-host-connection-record'

vi.mock('./wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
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

function service(enabled: boolean) {
  const connect = vi.fn(async () => ({}))
  const created = new WslHostService({
    userDataPath: () => '/profile',
    isEnabled: () => enabled,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    deferUntilRunning: () => {},
    readRunningDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] }),
    readDistroId: async () => null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a focus reconnect reads
  created.attach({
    get: () => null,
    isSettling: () => false,
    reachability: async () => 'unreachable',
    connect
  } as unknown as WslHostConnector)
  return { created, connect }
}

it('never connects the restored workspace host while the switch is off', async () => {
  const { created, connect } = service(false)
  await created.focusHost('wsl:ubuntu')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running restored host without booting it while the switch is on', async () => {
  const { created, connect } = service(true)
  await created.focusHost('wsl:ubuntu')
  await vi.waitFor(() =>
    expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
  )
})
