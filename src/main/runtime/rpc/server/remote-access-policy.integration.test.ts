// The OS policy that disables remote access, over real sockets: nothing listens, nothing pairs, and
// what was paired before is still listed, can be revoked, and works again once the policy is gone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  orcaDeployedConnectionFromOffer,
  type PairedRuntimeConnection
} from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { setRemoteAccessDisabledByPolicy } from '../../../../shared/remote-runtime/remote-access-policy'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeService } from '../../orca-runtime'
import { STATUS_METHODS } from '../methods/host-management/status'
import { createOwnerPairingOffer } from './pairing/pairing-offer-requests'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { sendRequest } from './runtime-rpc-test-harness'

const kernel = vi.hoisted(() => ({ wsl: false }))
vi.mock('./wsl-kernel', () => ({ runsOnWslKernel: () => kernel.wsl }))

const REFUSED = {
  available: false,
  reason: 'disabled_by_policy',
  guidance: 'Remote access is disabled by your administrator.'
}
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
let userDataPath: string
let running: OrcaRuntimeRpcServer | null = null

async function start(pinnedBindHost?: string): Promise<OrcaRuntimeRpcServer> {
  await running?.stop()
  running = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: STATUS_METHODS,
    ...(pinnedBindHost ? { pinnedBindHost } : {})
  })
  await running.start()
  return running
}

/** Pairs one device; the connection dials past this process's own outbound refusal, as another machine would. */
function pair(server: OrcaRuntimeRpcServer, scope: 'runtime' | 'mobile') {
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope, name: scope })
  if (!offer.available) {
    throw new Error(offer.guidance)
  }
  return {
    deviceId: offer.deviceId,
    connection: orcaDeployedConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
  }
}

function status(connection: PairedRuntimeConnection, server: OrcaRuntimeRpcServer) {
  const endpoint = server.getWebSocketEndpoint() ?? connection.endpoint
  return sendRemoteRuntimeRequestOnOwnSocket({ ...connection, endpoint }, 'status.get', null, 3_000)
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-remote-access-policy-'))
})

afterEach(async () => {
  await running?.stop()
  running = null
  kernel.wsl = false
  setRemoteAccessDisabledByPolicy(false)
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', realPlatform)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('disableRemoteAccess on a host', () => {
  it('stops listening, keeps grants and local access, and gives both back when lifted', async () => {
    const open = await start()
    const desktop = pair(open, 'runtime')
    const phone = pair(open, 'mobile')
    await expect(status(desktop.connection, open)).resolves.toMatchObject({ ok: true })
    await expect(status(phone.connection, open)).resolves.toMatchObject({ ok: true })

    setRemoteAccessDisabledByPolicy(true)
    const restricted = await start('0.0.0.0')
    expect(restricted.getWebSocketEndpoint()).toBeNull()
    await expect(status(desktop.connection, restricted)).rejects.toThrow()

    const metadata = readRuntimeMetadata(userDataPath)!
    expect(metadata.transports.map((transport) => transport.kind)).not.toContain('websocket')
    const local = metadata.transports.find((transport) => transport.kind !== 'websocket')!
    await expect(
      sendRequest(local.endpoint, { id: '1', authToken: metadata.authToken, method: 'status.get' })
    ).resolves.toMatchObject({ ok: true })

    const ids = () =>
      restricted
        .getDeviceRegistry()!
        .listDevices({ fresh: true })
        .map((d) => d.deviceId)
    expect(ids().toSorted()).toEqual([desktop.deviceId, phone.deviceId].toSorted())
    await expect(restricted.revokeMobileDevice(phone.deviceId)).resolves.toMatchObject({
      revoked: true
    })
    expect(ids()).toEqual([desktop.deviceId])

    setRemoteAccessDisabledByPolicy(false)
    const lifted = await start()
    await expect(status(desktop.connection, lifted)).resolves.toMatchObject({ ok: true })
    await expect(status(phone.connection, lifted)).rejects.toThrow()
  })

  it('refuses every kind of pairing code, LAN included, and writes no grant', async () => {
    setRemoteAccessDisabledByPolicy(true)
    const server = await start('0.0.0.0')
    const address = '192.168.1.24'
    for (const offer of [
      createOwnerPairingOffer(server, { scope: 'runtime', address }),
      createOwnerPairingOffer(server, { scope: 'mobile', address }),
      createOwnerPairingOffer(server, { scope: 'mobile', address, relay: true }),
      server.createMobilePairingOffer({ address, connectionMode: 'local-only' }),
      server.createAccountPhoneOffer('Phone', {
        accountId: 'a',
        sessionId: 's',
        phoneKey: 'k',
        until: Number.MAX_SAFE_INTEGER
      }),
      server.createPairingOffer({ address, scope: 'runtime' })
    ]) {
      expect(await offer).toMatchObject(REFUSED)
    }
    expect(server.getWebSocketEndpoint()).toBeNull()
    expect(server.getDeviceRegistry()!.listDevices({ fresh: true })).toEqual([])
  })

  // A Windows runner can't stand in for a Linux guest: its local transport is a named pipe.
  it.skipIf(process.platform === 'win32')(
    'leaves a WSL host its own desktop over loopback, and no one else',
    async () => {
      const open = await start()
      const phone = pair(open, 'mobile')
      await expect(status(phone.connection, open)).resolves.toMatchObject({ ok: true })

      vi.stubEnv('ORCA_WSL_ORCAD_HOST', '1')
      vi.stubEnv('WSL_DISTRO_NAME', 'Ubuntu')
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      setRemoteAccessDisabledByPolicy(true)
      // The variables alone, on an ordinary Linux host, open nothing.
      expect((await start('0.0.0.0')).getWebSocketEndpoint()).toBeNull()

      kernel.wsl = true
      const wsl = await start('0.0.0.0')
      expect(new URL(wsl.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')

      const desktop = pair(wsl, 'runtime')
      await expect(status(desktop.connection, wsl)).resolves.toMatchObject({ ok: true })
      await expect(status(phone.connection, wsl)).rejects.toThrow()
      const requested = await createOwnerPairingOffer(wsl, {
        scope: 'runtime',
        address: '10.0.0.5'
      })
      expect(requested).toMatchObject(REFUSED)
      expect(wsl.createPairingOffer({ scope: 'mobile' })).toMatchObject(REFUSED)
      expect(new URL(wsl.getWebSocketEndpoint()!).hostname).toBe('127.0.0.1')
    }
  )
})
