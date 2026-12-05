import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-newer-relay-'))
vi.mock('./daemon-newer-protocol-hold', () => ({
  installNewerDaemonRelayingCheck: () => {},
  newerDaemonStopping: () => false,
  heldNewerDaemonGenerations: () => ({
    runtimeDir,
    protocols: [999],
    instances: new Map([[999, 'newer-start']])
  })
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
