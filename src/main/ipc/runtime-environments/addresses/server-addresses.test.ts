import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  addEnvironmentFromPairingCode,
  addOrUpdateEnvironmentFromPairingCode,
  updateEnvironmentFromPairingCode
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  resolveDialEndpoint,
  setDialEndpointResolver
} from '../../../../shared/remote-runtime/pairing/remote-runtime-dial-endpoint'
import {
  changeServerAddresses,
  getServerAddresses,
  pairKeepingAddresses,
  startServerAddresses
} from './server-addresses'
import { probeServerAddress } from './server-address-probe'

vi.mock('./server-address-probe', () => ({ probeServerAddress: vi.fn(async () => ({ ok: true })) }))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))

const PAIRED = 'wss://orca.example.com/c/path'
const LAN = 'ws://192.168.1.20:6768/'
let userDataPath: string

const key = (letter: string) => `${letter.repeat(43)}=`

async function pair(
  name: string,
  publicKeyB64: string
): Promise<{
  id: string
  connection: PairedRuntimeConnection
}> {
  const environment = await addEnvironmentFromPairingCode(userDataPath, {
    name,
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: PAIRED,
      deviceToken: `token-${name}`,
      publicKeyB64
    })
  })
  return { id: environment.id, connection: getPreferredPairedRuntimeConnection(environment) }
}

function saveAddresses(servers: Record<string, unknown>): void {
  writeFileSync(
    join(userDataPath, 'orca-environment-addresses.json'),
    JSON.stringify({ version: 1, servers })
  )
}

const pinnedToLan = (hostPublicKeyB64: string) => ({
  hostPublicKeyB64,
  addresses: [{ id: 'paired' }, { id: 'lan', endpoint: LAN }],
  pinnedId: 'lan'
})

const start = () => startServerAddresses({ userDataPath, reopenTerminalStreams: () => {} })

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-server-addresses-'))
})

afterEach(() => {
  setDialEndpointResolver(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

it('dials the chosen address only for the server whose key it was saved with', async () => {
  const buildBox = await pair('build-box', key('a'))
  const other = await pair('other', key('b'))
  saveAddresses({ [buildBox.id]: pinnedToLan(buildBox.connection.hostPublicKeyB64) })
  await start()

  expect(resolveDialEndpoint(buildBox.connection)).toBe(LAN)
  // A phone reaching the server through this computer signs in with its own token.
  expect(
    resolveDialEndpoint({
      ...buildBox.connection,
      credential: { kind: 'token', deviceToken: 'phone' }
    })
  ).toBe(LAN)
  expect(resolveDialEndpoint({ ...buildBox.connection, dialsOwnEndpoint: true })).toBe(PAIRED)
  expect(resolveDialEndpoint(other.connection)).toBe(PAIRED)
})

it('falls back to the paired address when saved addresses are damaged or from another pairing', async () => {
  const damaged = await pair('damaged', key('a'))
  const repaired = await pair('repaired', key('b'))
  const intact = await pair('intact', key('c'))
  saveAddresses({
    [damaged.id]: { ...pinnedToLan(damaged.connection.hostPublicKeyB64), pinnedId: 'gone' },
    [repaired.id]: pinnedToLan(key('d')),
    [intact.id]: pinnedToLan(intact.connection.hostPublicKeyB64)
  })
  await start()

  expect(resolveDialEndpoint(damaged.connection)).toBe(PAIRED)
  expect(resolveDialEndpoint(repaired.connection)).toBe(PAIRED)
  expect(resolveDialEndpoint(intact.connection)).toBe(LAN)
})

it('adds the address a saved server is paired again at, replacing one of the same kind', async () => {
  const publicKeyB64 = key('a')
  const { id } = await pair('build-box', publicKeyB64)
  await start()
  const pairAgain = async (endpoint: string): Promise<string[]> => {
    await pairKeepingAddresses(userDataPath, publicKeyB64, () =>
      addOrUpdateEnvironmentFromPairingCode(userDataPath, {
        name: 'build-box',
        pairingCode: encodePairingOffer({ v: 2, endpoint, deviceToken: 'newer', publicKeyB64 })
      })
    )
    return (await getServerAddresses(id))!.addresses.map(({ host }) => host)
  }

  expect(await pairAgain(LAN)).toEqual(['192.168.1.20:6768', 'orca.example.com'])
  expect(await pairAgain('ws://100.64.0.7:6768')).toEqual([
    '192.168.1.20:6768',
    '100.64.0.7:6768',
    'orca.example.com'
  ])
  const pinned = (await getServerAddresses(id))!.addresses[0].id
  await changeServerAddresses(id, { kind: 'pin', id: pinned })
  expect(await pairAgain('ws://192.168.1.35:6768')).toEqual([
    '192.168.1.35:6768',
    '100.64.0.7:6768',
    'orca.example.com'
  ])
  // The pin was on the LAN address, so it follows its replacement.
  const { pinnedId, addresses } = (await getServerAddresses(id))!
  expect(addresses.find((address) => address.id === pinnedId)?.host).toBe('192.168.1.35:6768')
})

it('checks a new address with the access token the server holds now', async () => {
  const publicKeyB64 = key('a')
  const { id } = await pair('build-box', publicKeyB64)
  await start()
  await getServerAddresses(id)
  // Pairing swaps the link's token for one only this computer holds.
  await updateEnvironmentFromPairingCode(userDataPath, id, {
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: PAIRED,
      deviceToken: 'swapped',
      publicKeyB64
    })
  })
  await changeServerAddresses(id, { kind: 'add', address: '192.168.1.20' })

  expect(vi.mocked(probeServerAddress).mock.lastCall?.[0].credential).toEqual({
    kind: 'token',
    deviceToken: 'swapped'
  })
})
