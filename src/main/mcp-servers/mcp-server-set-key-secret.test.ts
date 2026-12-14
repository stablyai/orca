import '../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { getDaemonSocketPath } from '../daemon/launch/daemon-spawner'
import { DaemonServer } from '../daemon/server/daemon-server'
import { DaemonClient } from '../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../provider-relay/provider-relay-route'
import { mcpServerSetKey } from './mcp-server-set-key'
import { _resetMcpServerSetKeySecretForTests } from './mcp-server-set-key-secret'

const servers = [{ name: 'bot-tools', type: 'http', url: 'http://127.0.0.1:1/mcp' }]
const cleanups: (() => Promise<void> | void)[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function useTempUserData(): string {
  const userData = makeTempDir('set-key-user-')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  return userData
}

function routeTo(current: () => Promise<DaemonClient | null>): void {
  installProviderRelayRoute({
    current,
    all: async () => {
      const client = await current()
      return client ? [client] : []
    },
    appVersion: '0.0.0',
    idleStopMs: () => null
  })
}

async function startRealDaemon() {
  const dir = makeTempDir('set-key-daemon-')
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'daemon.token')
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: () => {
      throw new Error('no terminals here')
    }
  })
  await server.start()
  cleanups.push(() => server.shutdown())
  const connectClient = async () => {
    const client = new DaemonClient({ socketPath, tokenPath })
    await client.ensureConnected()
    cleanups.push(() => client.disconnect())
    return client
  }
  return { server, tokenPath, connectClient }
}

afterEach(async () => {
  installProviderRelayRoute(null)
  _resetSecretStoreForTests()
  _resetMcpServerSetKeySecretForTests()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

describe('mcpServerSetKeySecret (STA-19409)', () => {
  it('keeps one fingerprint across client restart on a real keyless daemon and rotates on replacement', async () => {
    const userData = useTempUserData()
    const daemonA = await startRealDaemon()
    const client1 = await daemonA.connectClient()
    routeTo(async () => client1)

    const kept = await mcpServerSetKey(servers)
    expect(existsSync(join(userData, 'mcp-server-set-key.sealed'))).toBe(false)

    // Overwriting the token file on disk cannot change an already-authenticated client's derived key.
    const liveToken = readFileSync(daemonA.tokenPath, 'utf8')
    writeFileSync(daemonA.tokenPath, 'replaced-endpoint-token', { mode: 0o600 })
    _resetMcpServerSetKeySecretForTests()
    expect(await mcpServerSetKey(servers)).toBe(kept)

    // Restore daemon A's live token, restart only the client (new process state + new DaemonClient).
    client1.disconnect()
    writeFileSync(daemonA.tokenPath, liveToken, { mode: 0o600 })
    _resetMcpServerSetKeySecretForTests()
    const client2 = await daemonA.connectClient()
    routeTo(async () => client2)
    expect(await mcpServerSetKey(servers)).toBe(kept)

    // Replacing the daemon gives a new launch nonce and token, rotating the fingerprint.
    const daemonB = await startRealDaemon()
    const client3 = await daemonB.connectClient()
    _resetMcpServerSetKeySecretForTests()
    routeTo(async () => client3)
    expect(await mcpServerSetKey(servers)).not.toBe(kept)
  })

  it('prefers OS keychain sealing, skips token lookup for empty sets, and handles no-route fallback', async () => {
    const userData = useTempUserData()
    const current = vi.fn(async () => null)
    routeTo(current)

    // Empty tool set never reads a secret or daemon route.
    expect(await mcpServerSetKey([])).toBe('none')
    expect(current).not.toHaveBeenCalled()

    // Sealed OS keychain secret is first choice and never queries the daemon route.
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(text, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8'),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      mockKeychain: () => false
    })
    const sealed = await mcpServerSetKey(servers)
    expect(current).not.toHaveBeenCalled()
    expect(existsSync(join(userData, 'mcp-server-set-key.sealed'))).toBe(true)

    // Direct/no-route fallback stays stable within one run and rotates after restart.
    _resetSecretStoreForTests()
    _resetMcpServerSetKeySecretForTests()
    installProviderRelayRoute(null)
    const run1 = await mcpServerSetKey(servers)
    expect(await mcpServerSetKey(servers)).toBe(run1)
    expect(run1).not.toBe(sealed)
    _resetMcpServerSetKeySecretForTests()
    expect(await mcpServerSetKey(servers)).not.toBe(run1)
  })

  it('coalesces concurrent requests, derives once per start, and handles unreadable token or nonce rotation', async () => {
    let nonce = 'nonce-a'
    const deriveStartKey = vi.fn(
      (_purpose: string): { launchNonce: string; key: Buffer } | null => ({
        launchNonce: nonce,
        key: Buffer.alloc(32, nonce === 'nonce-a' ? 1 : 2)
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub for DaemonClient key boundary
    const stubClient = {
      getDaemonIdentity: () => ({ pid: 1, startedAtMs: 1, launchNonce: nonce }),
      deriveStartKey
    } as unknown as DaemonClient
    const current = vi.fn(async () => stubClient)
    routeTo(current)

    const [a, b, c] = await Promise.all([
      mcpServerSetKey(servers),
      mcpServerSetKey(servers),
      mcpServerSetKey(servers)
    ])
    expect(a).toBe(b)
    expect(b).toBe(c)
    expect(current).toHaveBeenCalledTimes(1)
    expect(deriveStartKey).toHaveBeenCalledTimes(1)

    // Subsequent call for the same start uses cache without re-deriving.
    expect(await mcpServerSetKey(servers)).toBe(a)
    expect(deriveStartKey).toHaveBeenCalledTimes(1)

    // Nonce rotation during a read retries and caches the new start's key.
    _resetMcpServerSetKeySecretForTests()
    let calls = 0
    nonce = 'nonce-a'
    deriveStartKey.mockImplementation(() => {
      calls += 1
      if (calls === 1) {
        nonce = 'nonce-b'
        return null
      }
      return { launchNonce: nonce, key: Buffer.alloc(32, 2) }
    })
    const rotated = await mcpServerSetKey(servers)
    expect(rotated).not.toBe(a)
    expect(await mcpServerSetKey(servers)).toBe(rotated)

    // Unreadable/missing token gets one run-local key for that start.
    _resetMcpServerSetKeySecretForTests()
    nonce = 'nonce-c'
    deriveStartKey.mockImplementation(() => null)
    const unreadable = await mcpServerSetKey(servers)
    expect(await mcpServerSetKey(servers)).toBe(unreadable)
  })
})
