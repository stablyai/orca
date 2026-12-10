import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import {
  countLiveDaemonSessions,
  type ListSessionsResult
} from '../../protocol/daemon-rpc-contract'
import type { ProviderRelayHost } from '../../provider-relay/provider-relay-host'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonRelayServer } from '../daemon-relay-server'

// Replacement preflight kills a daemon whose listSessions counts zero live sessions
// (prepareDaemonReplacement -> getAliveDaemonSessionCount -> countLiveDaemonSessions),
// so a relay-only daemon that omits its relay counts loses its live chat agents.
describe.skipIf(process.platform === 'win32')('relay-only daemon listSessions', () => {
  let dir: string
  let server: DaemonRelayServer
  let client: DaemonClient
  let relays: Map<string, { live: boolean }>

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'daemon-relay-list-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'test.token')
    server = new DaemonRelayServer({ socketPath, tokenPath })
    await server.start()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: counting reads only `live`.
    relays = (server['relays'] as ProviderRelayHost)['relays'] as unknown as Map<
      string,
      { live: boolean }
    >
    client = new DaemonClient({ socketPath, tokenPath })
    await client.ensureConnected()
  })

  afterEach(async () => {
    relays.clear()
    client.disconnect()
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports held and running relays so recovery never reads live relays as zero', async () => {
    relays.set('r-running', { live: true })
    relays.set('r-ended-unread', { live: false })
    const result = await client.request<ListSessionsResult>('listSessions', undefined)
    expect(result).toMatchObject({ sessions: [], liveRelays: 2, runningRelays: 1 })
    expect(countLiveDaemonSessions(result)).toBe(2)
    expect(client.getDaemonIdentity()?.providerRelayUnendableCap).toBe(true)
  })

  it('omits providerRelayUnendableCap on pre-v74 relay daemon handshakes', async () => {
    const legacyDir = mkdtempSync(join(tmpdir(), 'daemon-relay-v73-'))
    const socketPath = getDaemonSocketPath(legacyDir, 73)
    const tokenPath = join(legacyDir, 'v73.token')
    const legacyServer = new DaemonRelayServer({ socketPath, tokenPath, protocolVersion: 73 })
    const legacyClient = new DaemonClient({ socketPath, tokenPath, protocolVersion: 73 })
    try {
      await legacyServer.start()
      await legacyClient.ensureConnected()
      expect(legacyClient.getDaemonIdentity()?.providerRelay).toBe(true)
      expect(legacyClient.getDaemonIdentity()?.providerRelayUnendableCap).toBeUndefined()
    } finally {
      legacyClient.disconnect()
      await legacyServer.shutdown()
      rmSync(legacyDir, { recursive: true, force: true })
    }
  })
})
