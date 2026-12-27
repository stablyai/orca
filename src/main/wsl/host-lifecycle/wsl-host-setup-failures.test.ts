// @orca-isolated-worker -- vi.mock replaces the running-distro read.
// The real service and connection manager over a fake WSL side.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import { WslOrcadConnectionManager } from '../orcad/wsl-orcad-connection'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import { WslHostAccountChangedError } from '../orcad/wsl-orcad-account-facts'
import type * as AccountMigration from './wsl-host-account-migration'
import type { WslHostConnector } from './wsl-host-connector-contract'
import { WslHostService } from './wsl-host-service'
import { loadWslHostSetupFailures, noteWslHostAddResult } from './wsl-host-setup-failures'

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readSettledConfirmedRunningWslDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] })
}))

vi.mock('./wsl-host-account-migration', async (importOriginal) => ({
  ...(await importOriginal<typeof AccountMigration>()),
  findPairedWslAccount: async () => ({ linuxUser: 'other' }),
  connectAsPairedWslAccount: async (
    _userDataPath: string,
    _record: unknown,
    _found: unknown,
    connect: () => Promise<unknown>
  ) => void (await connect())
}))

let userData: string
let holdsUbuntu: () => Promise<boolean>
const saved = () => existsSync(join(userData, 'wsl-host-setup-failures.json'))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-setup-failures-'))
  holdsUbuntu = loadWslHostSetupFailures(userData, () => ['\\\\wsl$\\Ubuntu\\home\\u\\repo'])
})
afterEach(() => rmSync(userData, { recursive: true, force: true }))

function hostService(deploy: (manager: WslOrcadConnectionManager) => Promise<never>) {
  const service = new WslHostService({
    userDataPath: () => userData,
    isEnabled: () => true,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {}
  })
  const manager: WslOrcadConnectionManager = new WslOrcadConnectionManager({
    onChange: (distro, connection, status) =>
      void service.handleConnectionChange(distro, connection, status),
    deployAndLaunch: () => deploy(manager)
  })
  const connect = vi.fn<WslHostConnector['connect']>((distro) => manager.ensure(distro))
  const readOrcadPublicKey = vi.fn<WslHostConnector['readOrcadPublicKey']>(async () => null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what an Add uses
  service.attach({
    listDistros: async () => [{ name: 'Ubuntu', id: 'guid', version: 2, state: 'running' }],
    readOrcadPublicKey,
    connect,
    get: (distro) => manager.get(distro),
    disconnect: (distro) => manager.close(distro),
    releaseHolder: async () => {}
  } as Partial<WslHostConnector> as WslHostConnector)
  return { service, connect, readOrcadPublicKey }
}

const RECORD: WslHostDeploymentRecord = {
  kind: 'wsl',
  distro: 'Ubuntu',
  environmentId: 'wsl:ubuntu',
  localPort: 1,
  remotePort: 2,
  createdAt: 1
}

const failed = async (): Promise<never> => {
  throw new Error('could not download Node')
}

it('saves a failed Add, but not one the user or a quit closed', async () => {
  const closed = hostService(async (manager) => {
    await manager.close('Ubuntu')
    return failed()
  })
  expect(await closed.service.add({ distro: 'Ubuntu' })).toMatchObject({
    ok: false,
    failureReason: 'interrupted'
  })
  expect(saved()).toBe(false)

  await hostService(failed).service.add({ distro: 'Ubuntu' })
  await vi.waitFor(() => expect(saved()).toBe(true))
})

it("never lets Orca's own Add start a distro that stopped after the list was read", async () => {
  const { service, connect, readOrcadPublicKey } = hostService(failed)
  await service.add({ distro: 'Ubuntu', startIfStopped: false, noBoot: true })
  expect(readOrcadPublicKey).toHaveBeenCalledWith('Ubuntu', true)
  expect(connect).toHaveBeenCalledWith('Ubuntu', expect.objectContaining({ noBoot: true }))
})

// Offline with a failed connect, the waiting projects have no other way back.
it('saves an unknown failure of a set-up host only while an unfinished move waits for it', async () => {
  const { service } = hostService(failed)
  vi.spyOn(service, 'recordForEnvironment').mockResolvedValue(RECORD)
  const automatic = { noBoot: true, background: true }
  await expect(service.connect('wsl:ubuntu', automatic)).rejects.toThrow()
  noteWslHostAddResult('Debian', { ok: false, kind: 'ssh-managed', message: '' })
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect(await holdsUbuntu()).toBe(false)

  await expect(service.connect('wsl:ubuntu', { ...automatic, onlyWayBack: true })).rejects.toThrow()
  await vi.waitFor(async () => expect(await holdsUbuntu()).toBe(true))
})

it('waits for the second try with the paired account before it saves a failed connect', async () => {
  const { service, connect } = hostService(async () => {
    throw new WslHostAccountChangedError('Ubuntu', { uid: '1000', name: 'u' })
  })
  vi.spyOn(service, 'recordForEnvironment').mockResolvedValue(RECORD)
  connect.mockImplementationOnce(connect.getMockImplementation()!)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service never reads it here
  connect.mockResolvedValue({} as WslOrcadConnection)
  await service.connect('wsl:ubuntu')
  expect(connect).toHaveBeenCalledTimes(2)
  // Another distro's save comes after anything the first try could have noted.
  noteWslHostAddResult('Debian', { ok: false, kind: 'ssh-managed', message: '' })
  await vi.waitFor(() => expect(saved()).toBe(true))
  expect(await holdsUbuntu()).toBe(false)
})
