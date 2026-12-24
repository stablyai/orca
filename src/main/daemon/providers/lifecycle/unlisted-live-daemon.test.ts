import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { installNewerDaemonRelayingCheck } from '../routing/daemon-newer-protocol-hold'
import { createRecordingMockSubprocess } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { disconnectDaemon, installDaemonProvider } from './daemon-provider-state'
import { findUnlistedLiveDaemon } from './unlisted-live-daemon'

const OLDER = PROTOCOL_VERSION - 1
const NEWER = PROTOCOL_VERSION + 1
let dir: string
let servers: DaemonServer[]

const endpoint = (protocolVersion: number) => ({
  protocolVersion,
  socketPath: getDaemonSocketPath(dir, protocolVersion),
  tokenPath: getDaemonTokenPath(dir, protocolVersion)
})

async function run(protocolVersion: number): Promise<DaemonServer> {
  const server = new DaemonServer({
    ...endpoint(protocolVersion),
    launchNonce: `v${protocolVersion}`,
    spawnSubprocess: () => createRecordingMockSubprocess()
  })
  servers.push(server)
  await server.start()
  return server
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-unlisted-'))
  servers = []
  await run(PROTOCOL_VERSION)
  installDaemonProvider(
    null,
    new DaemonPtyAdapter({ ...endpoint(PROTOCOL_VERSION), historyPath: dir })
  )
})
afterEach(async () => {
  installNewerDaemonRelayingCheck(() => false)
  await disconnectDaemon()
  await Promise.all(servers.map((server) => server.shutdown()))
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('finds nothing when only the listed daemon runs', async () => {
  await expect(findUnlistedLiveDaemon(dir)).resolves.toBeNull()
})

it('finds an older daemon Orca is not connected to', async () => {
  await run(OLDER)
  await expect(findUnlistedLiveDaemon(dir)).resolves.toBe('older')
})

it('finds a newer daemon, and says when its chats keep it from being reopened', async () => {
  await run(NEWER)
  await expect(findUnlistedLiveDaemon(dir)).resolves.toBe('newer')
  installNewerDaemonRelayingCheck((protocol) => protocol === NEWER)
  await expect(findUnlistedLiveDaemon(dir)).resolves.toBe('newer-with-chats')
})

it.each([
  ['skips', 'says it is kept for chats', true, true, null],
  ['does not skip', 'does not say so', false, true, 'older'],
  ['does not skip', 'is not connected', true, false, 'older']
])('%s an older daemon that %s', async (_, _case, kept, connected, found) => {
  const older = await run(OLDER)
  vi.spyOn(older['handover'], 'isDrainingForRelays', 'get').mockReturnValue(kept)
  const client = new DaemonClient(endpoint(OLDER))
  if (connected) {
    await client.ensureConnected()
  }
  installDaemonProvider(
    null,
    new DaemonPtyAdapter({ ...endpoint(PROTOCOL_VERSION), historyPath: dir }),
    new Set([client])
  )
  await expect(findUnlistedLiveDaemon(dir)).resolves.toBe(found)
})

it('cannot rule out a daemon process whose endpoint is gone', async () => {
  const { socketPath, tokenPath } = endpoint(OLDER)
  const child = spawn(
    process.execPath,
    ['-e', 'process.stdin.resume()', 'daemon-entry', socketPath, tokenPath],
    { windowsHide: true }
  )
  try {
    publishDaemonPidFile(getDaemonPidPath(dir, OLDER), {
      pid: child.pid!,
      startedAtMs: null,
      launchNonce: 'older'
    })
    await expect(findUnlistedLiveDaemon(dir)).resolves.toBe('unknown')
  } finally {
    child.kill()
  }
})
