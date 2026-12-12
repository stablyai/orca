import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BOOTSTRAP_PAIRING_PATH,
  encodeBootstrapPairingLink,
  type BootstrapPairing
} from '../../shared/remote-runtime/pairing/bootstrap-pairing-link'
import { DeviceRegistry } from '../runtime/rpc/server/pairing/device-registry'
import { BOOTSTRAP_MARKER_FILE } from '../runtime/rpc/server/pairing/bootstrap-pairing'
import { withBootstrapPairingEndpoint } from '../runtime/rpc/transports/websocket/bootstrap-pairing-endpoint'
import { BOOTSTRAP_PAIRING_FILE_ENV, startServeBootstrapPairing } from './serve-bootstrap-pairing'
import { HA_HANDOVER_FILE_ENV } from './serve-bootstrap-handover'

const NOW = 1_800_000_000_000
const KEY = 'S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2U='
const PAIRING: BootstrapPairing = {
  v: 1,
  endpoint: 'ws://203.0.113.10:6768',
  deviceId: '6f9619ff-8b86-4011-b42d-00c04fc964ff',
  token: 'A'.repeat(43),
  expiresAt: NOW + 3_600_000
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

describe('HA install link: the key goes out only once the answered mark is handed over', () => {
  let home = ''
  let server: Server | null = null
  afterEach(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)))
    await rm(home, { recursive: true, force: true })
  })

  it('answers 404 until the hand-over names the marker it just wrote, then the proven key', async () => {
    home = await mkdtemp(join(tmpdir(), 'orca-bootstrap-ha-'))
    const link = join(home, 'link')
    const handover = join(home, 'handed-over.json')
    await writeFile(link, encodeBootstrapPairingLink(PAIRING))
    const registry = new DeviceRegistry(home)
    await startServeBootstrapPairing(
      { getDeviceRegistry: () => registry, getE2EEPublicKey: () => KEY },
      home,
      { [BOOTSTRAP_PAIRING_FILE_ENV]: link, [HA_HANDOVER_FILE_ENV]: handover },
      () => NOW,
      300
    )
    server = createServer(
      withBootstrapPairingEndpoint((_request, response) => {
        response.statusCode = 500
        response.end()
      })
    )
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = address && typeof address === 'object' ? address.port : 0
    const ask = (): Promise<Response> =>
      fetch(`http://127.0.0.1:${port}${BOOTSTRAP_PAIRING_PATH}?d=${PAIRING.deviceId}`)

    // No hand-over yet: the mark is on disk but the next leader would not have it.
    expect((await ask()).status).toBe(404)
    const marker = await readFile(join(home, BOOTSTRAP_MARKER_FILE), 'utf8')
    expect(JSON.parse(marker).answered).toEqual([PAIRING.deviceId])

    // A hand-over of an older marker (before the answered mark) is not enough.
    const older = JSON.stringify({ adopted: [PAIRING.deviceId], answered: [], retired: [] })
    await writeFile(handover, JSON.stringify({ files: { [BOOTSTRAP_MARKER_FILE]: sha256(older) } }))
    expect((await ask()).status).toBe(404)

    await writeFile(
      handover,
      JSON.stringify({ files: { [BOOTSTRAP_MARKER_FILE]: sha256(marker) } })
    )
    const answered = await ask()
    expect(answered.status).toBe(200)
    expect(await answered.json()).toMatchObject({ v: 1, publicKeyB64: KEY })

    // A takeover restoring this state never answers again: the unused row is retired.
    await startServeBootstrapPairing(
      { getDeviceRegistry: () => new DeviceRegistry(home), getE2EEPublicKey: () => KEY },
      home,
      { [BOOTSTRAP_PAIRING_FILE_ENV]: link, [HA_HANDOVER_FILE_ENV]: handover },
      () => NOW,
      300
    )
    expect((await ask()).status).toBe(404)
    expect(new DeviceRegistry(home).getDevice(PAIRING.deviceId)).toBeNull()
  })
})
