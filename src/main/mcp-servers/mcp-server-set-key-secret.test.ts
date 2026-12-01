import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../provider-relay/provider-relay-route'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { mcpServerSetKey } from './mcp-server-set-key'
import { _resetMcpServerSetKeySecretForTests } from './mcp-server-set-key-secret'

const servers = [{ name: 'bot-tools', type: 'http', url: 'http://127.0.0.1:1/mcp' }]
const dirs: string[] = []

afterEach(() => {
  installProviderRelayRoute(null)
  _resetMcpServerSetKeySecretForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function routeTo(daemonStart: { launchNonce: string; token: string } | null): void {
  let client: DaemonClient | null = null
  if (daemonStart) {
    const dir = mkdtempSync(join(tmpdir(), 'set-key-daemon-'))
    dirs.push(dir)
    const tokenPath = join(dir, 'daemon.token')
    writeFileSync(tokenPath, daemonStart.token, { mode: 0o600 })
    const identity = { pid: 1, startedAtMs: 1, launchNonce: daemonStart.launchNonce }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the key reads only these two members of a client
    client = { tokenPath, getDaemonIdentity: () => identity } as unknown as DaemonClient
  }
  installProviderRelayRoute({
    current: async () => client,
    all: async () => (client ? [client] : []),
    appVersion: '0.0.0',
    idleStopMs: () => null
  })
}

/** The key a process started now gives `servers`, on a host with no OS keychain. */
async function keyAfterRestart(daemonStart: { launchNonce: string; token: string } | null) {
  _resetSecretStoreForTests()
  _resetMcpServerSetKeySecretForTests()
  routeTo(daemonStart)
  return mcpServerSetKey(servers)
}

// STA-19409: an agent the daemon kept must not read as "tools changed" after a restart.
it('keeps one key per daemon start across restarts on a keyring-less host', async () => {
  const start = { launchNonce: 'nonce-a', token: 'token-a' }
  const kept = await keyAfterRestart(start)
  expect(await keyAfterRestart(start)).toBe(kept)
  // A new daemon start (new nonce, even with the same token file) rotates the key.
  expect(await keyAfterRestart({ ...start, launchNonce: 'nonce-b' })).not.toBe(kept)
  expect(await keyAfterRestart({ ...start, token: 'token-b' })).not.toBe(kept)
  // An unreadable token gives this run one key for that start, however many launches ask.
  _resetMcpServerSetKeySecretForTests()
  routeTo({ launchNonce: 'nonce-c', token: '' })
  const unreadable = await mcpServerSetKey(servers)
  expect(await mcpServerSetKey(servers)).toBe(unreadable)
  // With no daemon, the key is this run's alone.
  expect(await keyAfterRestart(null)).not.toBe(await keyAfterRestart(null))
})
