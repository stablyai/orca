// @orca-isolated-worker -- vi.mock replaces the running-distro read.
// The real service and connection manager over a fake WSL side.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import { WslOrcadConnectionManager } from '../orcad/wsl-orcad-connection'
import type { WslHostConnector } from './wsl-host-connector-contract'
import { WslHostService } from './wsl-host-service'
import { loadWslHostSetupFailures } from './wsl-host-setup-failures'

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readSettledConfirmedRunningWslDistros: async () => ({ status: 'confirmed', distros: ['Ubuntu'] })
}))

let userData: string
const saved = () => existsSync(join(userData, 'wsl-host-setup-failures.json'))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-setup-failures-'))
  loadWslHostSetupFailures(userData, () => [])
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

const failed = async (): Promise<never> => {
  throw new Error('could not download Node')
}

it('saves a failed Add, but not one the user or a quit closed', async () => {
  const closed = hostService(async (manager) => {
    await manager.close('Ubuntu')
    return failed()
  })
  expect(await closed.service.add({ distro: 'Ubuntu' })).toMatchObject({ ok: false, closed: true })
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
