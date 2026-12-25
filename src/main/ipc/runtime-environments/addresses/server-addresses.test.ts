import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  addEnvironmentFromPairingCode,
  addOrUpdateEnvironmentFromPairingCode,
  removeEnvironment,
  updateEnvironmentFromPairingCode
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  resolveDialEndpoint,
  setDialEndpointResolver
} from '../../../../shared/remote-runtime/pairing/remote-runtime-dial-endpoint'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import {
  requestConnections,
  sharedControlConnections
} from '../connections/runtime-environment-connection-caches'
import type * as Connections from '../connections/runtime-environment-request-connections'
import {
  changeServerAddresses,
  getServerAddresses,
  pairKeepingAddresses,
  reloadServerAddresses,
  startServerAddresses
} from './server-addresses'

const status = vi.hoisted((): { snapshot: RuntimeHostStatusSnapshot | null } => ({
  snapshot: null
}))
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket', () => ({
  sendRemoteRuntimeRequestOnOwnSocket: vi.fn(async () => ({ ok: true }))
}))
vi.mock('../connections/runtime-environment-request-connections', async (original) => ({
  ...(await original<typeof Connections>()),
  getRuntimeEnvironmentStatusSnapshot: () => status.snapshot
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => tmpdir() },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))

const ANSWER: RuntimeRpcResponse<unknown> = {
  id: 'status',
  ok: true,
  result: null,
  _meta: { runtimeId: 'runtime' }
}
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
  pairedEndpoint: PAIRED,
  addresses: [{ id: 'paired' }, { id: 'lan', endpoint: LAN }],
  pinnedId: 'lan'
})

const reopened = vi.fn()
const start = () => startServerAddresses({ userDataPath, reopenStreams: reopened })

/** A server's cached sockets, as far as moving them goes. */
function openConnections(environmentId: string, transport: 'ready' | 'disconnected') {
  const control = {
    pending: 0,
    isReady: () => transport === 'ready',
    getDiagnostics: () => ({ pendingRequestCount: control.pending }),
    socketGeneration: { peek: () => 1 },
    reconnectNow: vi.fn()
  }
  const requests = { hasPendingRequests: () => false, close: vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moving a server uses only these members.
  sharedControlConnections.set(environmentId, {
    pairingKey: '',
    answeredAt: () => null,
    connection: control
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moving a server uses only these members.
  requestConnections.set(environmentId, { pairingKey: '', connection: requests } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the policy reads only these fields.
  status.snapshot = {
    environmentId,
    transport,
    verification: transport === 'ready' ? 'verified' : 'unavailable'
  } as RuntimeHostStatusSnapshot
  return { control, requests }
}

const realTimeout = setTimeout
/** Runs the policy's waits quickly while file reads take their real time. */
async function pass(ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += 250) {
    await vi.advanceTimersByTimeAsync(250)
    await new Promise((resolve) => realTimeout(resolve, 5))
  }
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-server-addresses-'))
  status.snapshot = null
  reopened.mockClear()
  vi.mocked(sendRemoteRuntimeRequestOnOwnSocket).mockResolvedValue(ANSWER)
})

afterEach(() => {
  vi.useRealTimers()
  sharedControlConnections.clear()
  requestConnections.clear()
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
  const broken = await pair('broken', key('e'))
  const repaired = await pair('repaired', key('b'))
  const intact = await pair('intact', key('c'))
  saveAddresses({
    [damaged.id]: { ...pinnedToLan(damaged.connection.hostPublicKeyB64), pinnedId: 'gone' },
    [broken.id]: { ...pinnedToLan(broken.connection.hostPublicKeyB64), pairedEndpoint: 'broken' },
    [repaired.id]: pinnedToLan(key('d')),
    [intact.id]: pinnedToLan(intact.connection.hostPublicKeyB64)
  })
  await start()

  expect(resolveDialEndpoint(damaged.connection)).toBe(PAIRED)
  expect(resolveDialEndpoint(broken.connection)).toBe(PAIRED)
  expect(resolveDialEndpoint(repaired.connection)).toBe(PAIRED)
  expect(resolveDialEndpoint(intact.connection)).toBe(LAN)
})

it('changes the saved list of a server whose addresses could not be read at start', async () => {
  const { id, connection } = await pair('build-box', key('a'))
  const path = join(userDataPath, 'orca-environment-addresses.json')
  mkdirSync(path)
  await start()
  const { control } = openConnections(id, 'ready')
  await expect(changeServerAddresses(id, { kind: 'pin', id: null })).rejects.toThrow()
  rmdirSync(path)
  saveAddresses({ [id]: pinnedToLan(connection.hostPublicKeyB64) })

  const added = await changeServerAddresses(id, { kind: 'add', address: '100.64.0.7:6768' })
  expect(added.ok && added.addresses).toMatchObject({
    pinnedId: 'lan',
    addresses: [{ host: '100.64.0.7:6768' }, { id: 'paired' }, { id: 'lan' }]
  })
  // It connected at the paired address meanwhile, so the pin takes a move.
  await vi.waitFor(() => expect(control.reconnectNow).toHaveBeenCalledOnce())
  expect(resolveDialEndpoint(connection)).toBe(LAN)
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
  openConnections(id, 'ready')
  expect(await pairAgain('ws://100.64.0.7:6768')).toEqual([
    '192.168.1.20:6768',
    '100.64.0.7:6768',
    'orca.example.com'
  ])
  const pinned = (await getServerAddresses(id))!.addresses[0].id
  // Pairing replaces every connection, so the best address is used at once.
  expect((await getServerAddresses(id))!.activeId).toBe(pinned)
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

  expect(vi.mocked(sendRemoteRuntimeRequestOnOwnSocket).mock.lastCall?.[0].credential).toEqual({
    kind: 'token',
    deviceToken: 'swapped'
  })
})

it('moves the connections in use to a better address added while connected', async () => {
  const { id, connection } = await pair('build-box', key('a'))
  await start()
  const { control, requests } = openConnections(id, 'ready')
  control.pending = 1
  // Not setImmediate, which the environment store's worker needs.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const result = await changeServerAddresses(id, { kind: 'add', address: '192.168.1.20' })
  expect(result.ok && result.addresses.activeId).toBe('paired')
  await pass(12_000)
  expect(control.reconnectNow).not.toHaveBeenCalled()
  expect(resolveDialEndpoint(connection)).toBe(PAIRED)

  control.pending = 0
  await pass(1_000)
  expect(resolveDialEndpoint(connection)).toBe(LAN)
  expect(control.reconnectNow.mock.calls).toEqual([[{ replaceReady: true }]])
  expect(requests.close).toHaveBeenCalledOnce()
  expect(reopened.mock.calls).toEqual([[id, 'terminals']])
})

it('moves everything off an address that is removed while in use', async () => {
  const { id, connection } = await pair('build-box', key('a'))
  saveAddresses({ [id]: { ...pinnedToLan(connection.hostPublicKeyB64), pinnedId: 'lan' } })
  await start()
  const { control } = openConnections(id, 'ready')
  expect(resolveDialEndpoint(connection)).toBe(LAN)
  await changeServerAddresses(id, { kind: 'remove', id: 'lan' })

  expect(resolveDialEndpoint(connection)).toBe(PAIRED)
  expect(control.reconnectNow).toHaveBeenCalledOnce()
  expect(reopened.mock.calls).toEqual([[id, 'all']])
})

it('redials a dropped connection as soon as an address answers', async () => {
  const { id, connection } = await pair('build-box', key('a'))
  saveAddresses({ [id]: { ...pinnedToLan(connection.hostPublicKeyB64), pinnedId: null } })
  vi.mocked(sendRemoteRuntimeRequestOnOwnSocket).mockImplementation(async ({ endpoint }) => {
    if (endpoint === PAIRED) {
      throw new Error('Unreachable')
    }
    return ANSWER
  })
  const { control } = openConnections(id, 'disconnected')
  await start()
  await vi.waitFor(() => expect(control.reconnectNow).toHaveBeenCalled())
  expect(reopened.mock.calls).toEqual([[id, 'all']])
})

it('keeps the address in use when a window opens on a running headless server', async () => {
  const { id, connection } = await pair('build-box', key('a'))
  const saved = pinnedToLan(connection.hostPublicKeyB64)
  saveAddresses({
    [id]: { ...saved, addresses: saved.addresses.toReversed(), pinnedId: null }
  })
  vi.mocked(sendRemoteRuntimeRequestOnOwnSocket).mockImplementation(async ({ endpoint }) => {
    if (endpoint === LAN) {
      throw new Error('Unreachable')
    }
    return ANSWER
  })
  openConnections(id, 'disconnected')
  await start()
  await vi.waitFor(() => expect(resolveDialEndpoint(connection)).toBe(PAIRED), 5_000)
  await start()
  expect(resolveDialEndpoint(connection)).toBe(PAIRED)
})

it('keeps the pin and the other addresses when Orca stops while pairing a server again', async () => {
  const publicKeyB64 = key('a')
  const { id } = await pair('build-box', publicKeyB64)
  await start()
  const stopWhilePairing = async (endpoint: string) => {
    const pairing = pairKeepingAddresses(userDataPath, publicKeyB64, async () => {
      await updateEnvironmentFromPairingCode(userDataPath, id, {
        pairingCode: encodePairingOffer({ v: 2, endpoint, deviceToken: 'newer', publicKeyB64 })
      })
      throw new Error('stopped')
    })
    await expect(pairing).rejects.toThrow('stopped')
    await reloadServerAddresses()
    const { addresses, pinnedId } = (await getServerAddresses(id))!
    return addresses.map((address) => (address.id === pinnedId ? '* ' : '') + address.host)
  }

  expect(await stopWhilePairing(LAN)).toEqual(['192.168.1.20:6768', 'orca.example.com'])
  await changeServerAddresses(id, { kind: 'pin', id: 'paired' })
  expect(await stopWhilePairing('ws://100.64.0.7:6768')).toEqual([
    '* 192.168.1.20:6768',
    '100.64.0.7:6768',
    'orca.example.com'
  ])
})

it('refuses an address checked for a server that another one has since replaced', async () => {
  const { id } = await pair('build-box', key('a'))
  await start()
  vi.mocked(sendRemoteRuntimeRequestOnOwnSocket).mockImplementation(async () => {
    await removeEnvironment(userDataPath, id)
    await pair('build-box', key('b'))
    return ANSWER
  })
  const result = await changeServerAddresses('build-box', { kind: 'add', address: '192.168.1.20' })
  expect(result).toEqual({ ok: false, reason: 'different-server' })
})

it('follows the command line pairing a server again or removing it', async () => {
  const publicKeyB64 = key('a')
  const { id } = await pair('build-box', publicKeyB64)
  const hosts = async () => (await getServerAddresses(id))!.addresses.map(({ host }) => host)
  const pairAt = (endpoint: string) =>
    updateEnvironmentFromPairingCode(userDataPath, id, {
      pairingCode: encodePairingOffer({ v: 2, endpoint, deviceToken: 'newer', publicKeyB64 })
    }).then(reloadServerAddresses)
  await start()
  expect(await hosts()).toEqual(['orca.example.com'])
  await pairAt('wss://other.example.com')
  expect(await hosts()).toEqual(['other.example.com'])

  await changeServerAddresses(id, { kind: 'add', address: `${PAIRED}-secret` })
  await pairAt(`${PAIRED}-secret`)
  expect(await hosts()).toEqual(['other.example.com', 'orca.example.com'])

  await changeServerAddresses(id, { kind: 'add', address: 'wss://third.example.com/c/secret' })
  await removeEnvironment(userDataPath, id)
  await reloadServerAddresses()
  const file = readFileSync(join(userDataPath, 'orca-environment-addresses.json'), 'utf8')
  expect(file).not.toContain('secret')
})
