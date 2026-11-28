import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-newer-relay-'))
writeFileSync(
  join(runtimeDir, 'daemon-v999.pid'),
  JSON.stringify({ pid: process.pid, launchNonce: 'newer-start' })
)
vi.mock('./daemon-newer-protocol-hold', () => ({ heldNewerDaemonProtocols: () => [999] }))
vi.mock('../../launch/daemon-launch-paths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../launch/daemon-launch-paths')>()),
  getDaemonRuntimeDir: () => runtimeDir
}))

const { newerDaemonRelayClients, newerDaemonUnreachable } =
  await import('./daemon-newer-protocol-relay-clients')

describe("a newer Orca's daemon, from an older app", () => {
  afterAll(() => rmSync(runtimeDir, { recursive: true, force: true }))

  it('only ever carries relay requests, and never a spawn or a notify', async () => {
    const [client] = newerDaemonRelayClients()
    for (const type of ['relaySpawn', 'createOrAttach', 'kill', 'shutdown', 'listSessions']) {
      await expect(client.request(type, {})).rejects.toThrow('A newer daemon only relays chats')
    }
    // A relay request reaches the transport (here unconnected) instead of the guard.
    await expect(client.request('relayList', undefined)).rejects.toThrow('Not connected')
    expect(client.notify('write', {})).toBe(false)
    expect(newerDaemonUnreachable('newer-start')).toBe(true)
    expect(newerDaemonUnreachable('another-start')).toBe(false)
  })
})
