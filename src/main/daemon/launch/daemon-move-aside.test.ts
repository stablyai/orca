import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  CHATS_ASIDE_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import { DaemonServer } from '../server/daemon-server'
import { DaemonClient } from '../transport/client/daemon-client'
import { moveChatDaemonAside, moveChatDaemonBack } from './daemon-move-aside'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from './daemon-spawner'

// Losing either daemon's address here strands open terminals or a running chat.
it('gives a successor the address of each daemon with chats, and gives it back while that is free', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aside-'))
  const at = (version: number) => ({
    socketPath: getDaemonSocketPath(dir, version),
    tokenPath: getDaemonTokenPath(dir, version),
    pidPath: getDaemonPidPath(dir, version)
  })
  const [firstAside = 0, secondAside = 0] = CHATS_ASIDE_PROTOCOL_VERSIONS
  const serve = async (launchNonce: string) => {
    const server = new DaemonServer({
      ...at(PROTOCOL_VERSION),
      launchNonce,
      spawnSubprocess: () => Promise.reject(new Error('No terminals here')),
      publishEndpointOwnership: (path) =>
        path && publishDaemonPidFile(path, { pid: process.pid, startedAtMs: 1, launchNonce })
    })
    vi.spyOn(server['relays'], 'idle').mockReturnValue(false)
    await server.start()
    onTestFinished(() => server.shutdown())
    return server
  }
  const ownerAt = async (protocolVersion: number) => {
    const client = new DaemonClient({ ...at(protocolVersion), protocolVersion })
    await client.ensureConnectedWithin(2_000)
    onTestFinished(() => client.disconnect())
    return { client, nonce: client.getDaemonIdentity()?.launchNonce }
  }
  onTestFinished(() => rm(dir, { recursive: true, force: true }))

  await serve('old')
  const first = await ownerAt(PROTOCOL_VERSION)
  const old = { protocolVersion: firstAside, launchNonce: 'old' }
  expect(await moveChatDaemonAside(dir, first.client)).toEqual({ aside: old })
  first.client.disconnect()
  await moveChatDaemonBack(dir, old)
  const returned = await ownerAt(PROTOCOL_VERSION)
  expect(returned.nonce).toBe('old')

  // A move back sent before the move aside settles must win, in both the hello and the export check.
  const rebind = (protocolVersion: number) =>
    returned.client.request('rebindEndpoint', { ...at(protocolVersion), protocolVersion })
  await Promise.all([rebind(firstAside), rebind(PROTOCOL_VERSION)])
  const targetProtocolVersion = PROTOCOL_VERSION
  expect(
    await returned.client.request('exportHandoverState', { targetProtocolVersion })
  ).toMatchObject({ ok: false, reason: 'provider_relays_active' })
  returned.client.disconnect()
  const settled = await ownerAt(PROTOCOL_VERSION)
  expect(settled.nonce).toBe('old')

  expect(await moveChatDaemonAside(dir, settled.client)).toEqual({ aside: old })
  // A later removal would hit the successor's files.
  expect(await readdir(dir)).not.toContain(basename(at(PROTOCOL_VERSION).tokenPath))
  expect(await readdir(dir)).not.toContain(basename(at(PROTOCOL_VERSION).pidPath))
  await serve('new')
  const successor = await ownerAt(PROTOCOL_VERSION)
  expect(successor.nonce).toBe('new')
  expect(await readFile(at(PROTOCOL_VERSION).pidPath, 'utf8')).toContain('"new"')
  expect((await ownerAt(firstAside)).nonce).toBe('old')

  // A second one takes the next address; giving the current one back must not pick the first instead.
  const second = { protocolVersion: secondAside, launchNonce: 'new' }
  expect(await moveChatDaemonAside(dir, successor.client)).toEqual({ aside: second })
  successor.client.disconnect()
  await moveChatDaemonBack(dir, { ...second, protocolVersion: firstAside })
  expect((await ownerAt(firstAside)).nonce).toBe('old')
  await moveChatDaemonBack(dir, second)
  let current = await ownerAt(PROTOCOL_VERSION)
  expect(current.nonce).toBe('new')

  const addresses = CHATS_ASIDE_PROTOCOL_VERSIONS.length
  for (let taken = 1; taken < addresses; taken++) {
    expect((await moveChatDaemonAside(dir, current.client)).aside?.launchNonce).toBe(current.nonce)
    await serve(`new-${taken}`)
    current = await ownerAt(PROTOCOL_VERSION)
  }
  expect(await moveChatDaemonAside(dir, current.client)).toEqual({
    aside: null,
    reason: 'no_free_address'
  })
  expect((await ownerAt(PROTOCOL_VERSION)).nonce).toBe(`new-${addresses - 1}`)
})
