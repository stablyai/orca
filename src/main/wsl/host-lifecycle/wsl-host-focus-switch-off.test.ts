// @orca-isolated-worker -- vi.mock replaces the host records the service reads and writes.
// With "WSL distros as hosts" off, Orca never makes a saved host's first connect (a launch restore,
// a switch); a host connected this session reconnects after a drop or a stop, as before.
import { expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnector } from './wsl-host-connector-contract'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import { WslHostService } from './wsl-host-service'
import { noteWslHostIdleStop } from './wsl-host-idle-stop'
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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
const connection = {} as WslOrcadConnection

function service(enabled: boolean, reachability: () => string = () => 'unreachable') {
  const connect = vi.fn(async () => connection)
  const resumes: (() => unknown)[] = []
  const created = new WslHostService({
    userDataPath: () => '/profile',
    isEnabled: () => enabled,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    deferUntilRunning: (_distro, _key, task) => void resumes.push(task),
    readRunningDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] }),
    readDistroId: async () => null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a reconnect reads
  created.attach({
    get: () => null,
    isSettling: () => false,
    reachability: async () => reachability(),
    connect
  } as unknown as WslHostConnector)
  return { created, connect, resumes }
}

/** The user's Connect earlier this session: its server reported Ready. */
const connectedThisSession = (created: WslHostService) =>
  created.handleConnectionChange('Ubuntu', connection, { state: 'ready', census: null })

it('never connects the host of a workspace a launch restores while the switch is off', async () => {
  const { created, connect } = service(false)
  const ensure = vi.spyOn(created, 'ensureForRuntimeCall')
  // Refused before any connect starts, so nothing is left in flight to wait on.
  await created.focusHost('wsl:ubuntu', false)
  expect(ensure).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running host the user switches to while the switch is off, without booting it', async () => {
  const { created, connect } = service(false)
  await created.focusHost('wsl:ubuntu', true)
  await vi.waitFor(() =>
    expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
  )
})

it('connects a never-connected host for the user’s New Terminal while the switch is off', async () => {
  const { created, connect } = service(false)
  created.setVisibleWork(['wsl:ubuntu'])
  // terminal.create reaches main untagged: neither background nor a restore.
  await created.ensureForRuntimeCall('wsl:ubuntu')
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})

it('connects a running restored host without booting it while the switch is on', async () => {
  const { created, connect } = service(true)
  await created.focusHost('wsl:ubuntu', false)
  await vi.waitFor(() =>
    expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
  )
})

it('reconnects a host connected this session after it drops, with the switch off', async () => {
  const { created, connect } = service(false)
  await connectedThisSession(created)
  created.setVisibleWork(['wsl:ubuntu'])
  // A background read after the connection dropped.
  await created.ensureForRuntimeCall('wsl:ubuntu', undefined, false, true)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})

it('resumes a parked host connected this session once its distro runs again', async () => {
  let state = 'stopped'
  const { created, connect, resumes } = service(false, () => state)
  await connectedThisSession(created)
  created.setVisibleWork(['wsl:ubuntu'])
  await expect(created.ensureForRuntimeCall('wsl:ubuntu')).rejects.toThrow('stopped')
  state = 'unreachable'
  await resumes[0]?.()
  await vi.waitFor(() =>
    expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
  )
})

it('wakes a host Orca stopped idle when its workspace is restored, if connected this session', async () => {
  const { created, connect } = service(false)
  await connectedThisSession(created)
  noteWslHostIdleStop('wsl:ubuntu')
  await created.focusHost('wsl:ubuntu', false)
  // The wake is the one connect that may boot: Orca stopped this distro itself.
  await vi.waitFor(() => expect(connect).toHaveBeenCalledWith('Ubuntu'))
})
