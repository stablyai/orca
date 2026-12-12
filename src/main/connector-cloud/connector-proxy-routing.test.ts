import { createServer as createHttpServer, type IncomingMessage } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { z } from 'zod'
import { PROXY_ENVIRONMENT_KEYS } from '../../shared/network/network-proxy'
import {
  listeningPort,
  startConnectProxy
} from '../../shared/network/websocket/connect-proxy.test-fixture'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setMainHttpClient } from '../network/http-client'
import { recordMainHttpClient } from '../network/recording-main-http-client.test-fixture'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { linkOrcaProfileToCloud } from '../orca-profiles/cloud-auth/profile-cloud-index'
import { signInCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { InviteWake } from './connector-invite-wake'
import { desktopConnectorTokenMint } from './connector-token-mint'
import { ConnectorAccountTransport } from './connector-transport'
import { createConnectorWakeSocket } from './connector-wake-socket'
import { FakeWakeSockets } from './fake-wake-socket.test-fixture'

const AUTH = 'https://auth.proxy.invalid'
const CONNECTOR = 'https://connector.proxy.invalid'
const FUTURE_EXPIRES_AT_MS = Date.UTC(2099, 0, 1)

const authConfig: OrcaCloudAuthConfig = {
  apiBaseUrl: AUTH,
  authorizeEndpoint: `${AUTH}/authorize`,
  sessionEndpoint: `${AUTH}/session`,
  refreshEndpoint: `${AUTH}/refresh`,
  capabilitiesEndpoint: `${AUTH}/capabilities`,
  profileEndpoint: `${AUTH}/profile`,
  orgEndpoint: `${AUTH}/org`,
  logoutEndpoint: `${AUTH}/logout`,
  relayTokenEndpoint: `${AUTH}/relay-token`,
  connectorTokenEndpoint: `${AUTH}/connector-token`,
  relayDirectorUrl: AUTH,
  clientId: 'client-1',
  scope: 'openid'
}

const cloudSummary = { userId: 'ada', cloudProfileId: 'cp-ada', email: 'ada@example.test' }

async function startWsServer(): Promise<{
  port: number
  requests: IncomingMessage[]
  close: () => Promise<void>
}> {
  const requests: IncomingMessage[] = []
  const server = createHttpServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (_socket, request) => {
    requests.push(request)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    requests,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe('connector cloud proxy-aware networking', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  let userDataPath = ''

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-connector-proxy-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(`sealed:${value}`),
      decryptString: (cipher) => cipher.toString().slice('sealed:'.length),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
  })

  afterEach(async () => {
    setMainHttpClient(null)
    setNetworkProxySettingsSource(null)
    vi.unstubAllEnvs()
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('mints connector tokens through the main HTTP client by default', async () => {
    const profileId = ensureActiveOrcaProfile(userDataPath).profile.id
    signInCloudSession(profileId, userDataPath, {
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: FUTURE_EXPIRES_AT_MS,
      capabilities: { flags: {}, refreshedAt: 1 },
      cloud: { ...cloudSummary, linkedAt: 1 }
    })
    linkOrcaProfileToCloud(profileId, { ...cloudSummary, linkedAt: 1 }, userDataPath)
    const seen = recordMainHttpClient(() =>
      Response.json({ connectorToken: 'ctok-1', expiresAt: FUTURE_EXPIRES_AT_MS })
    )

    const result = await desktopConnectorTokenMint(authConfig, userDataPath, 'ada')()

    expect(result.ok).toBe(true)
    expect(seen).toEqual([`${AUTH}/connector-token`])
  })

  it('sends ConnectorAccountTransport calls through the main HTTP client by default', async () => {
    const seen = recordMainHttpClient(() => Response.json({ ok: true }))
    const transport = new ConnectorAccountTransport(CONNECTOR, async () => ({
      ok: true,
      value: { connectorToken: 'ctok-1', expiresAt: FUTURE_EXPIRES_AT_MS }
    }))

    const result = await transport.call(
      '/v1/connector/hello',
      { v: 1 },
      z.object({ ok: z.boolean() })
    )

    expect(result).toEqual({ ok: true, value: { ok: true } })
    expect(seen).toEqual([`${CONNECTOR}/v1/connector/hello`])
  })

  it('reads InviteWake sign-in shares through the main HTTP client by default', async () => {
    const seen = recordMainHttpClient(() => Response.json({ v: 1, shares: [] }))
    const invites = new InviteWake({
      origin: CONNECTOR,
      account: () => 'ada',
      connectorHolds: () => false,
      connectorRead: async () => {
        throw new Error('expected sign-in share read')
      },
      signIn: {
        call: async (operation) => ({ status: 'ok', value: await operation('access-1') }),
        machineId: async () => 'machine-1',
        freshWakeToken: async () => ({ token: 'wake-1', expiresAt: FUTURE_EXPIRES_AT_MS })
      },
      wakeSocketFactory: new FakeWakeSockets().factory
    })

    const result = await invites.readShares(
      '/v1/connector/shares/mine',
      z.object({ v: z.literal(1), shares: z.array(z.unknown()) })
    )
    invites.stop()

    expect(result).toEqual({ ok: true, value: { v: 1, shares: [] } })
    expect(seen).toEqual([`${CONNECTOR}/v1/connector/shares/mine`])
  })

  it('tunnels createConnectorWakeSocket through the app-configured proxy', async () => {
    for (const key of PROXY_ENVIRONMENT_KEYS) {
      vi.stubEnv(key, '')
    }
    const wsServer = await startWsServer()
    cleanups.push(wsServer.close)
    const proxy = await startConnectProxy({ forwardPort: wsServer.port })
    cleanups.push(proxy.close)
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: `http://127.0.0.1:${proxy.port}` }))

    const ws = createConnectorWakeSocket('ws://connector.proxy.invalid:8080/wake', {
      authorization: 'Bearer wake-1'
    })
    cleanups.push(() => {
      ws.terminate()
    })
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve())
      ws.on('error', reject)
    })

    expect(wsServer.requests[0]?.headers.authorization).toBe('Bearer wake-1')
    expect(proxy.connects.map((entry) => entry.url)).toEqual(['connector.proxy.invalid:8080'])
  })
})
