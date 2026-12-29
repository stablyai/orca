import { spawn } from 'node:child_process'
import { once } from 'node:events'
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
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { installNewerDaemonRelayingCheck } from '../routing/daemon-newer-protocol-hold'
import { createRecordingMockSubprocess } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { disconnectDaemon, installDaemonProvider } from './daemon-provider-state'
import { findUnlistedLiveDaemon } from './unlisted-live-daemon'

const OLDER = PROTOCOL_VERSION - 1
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

it('finds an older daemon Orca is not connected to', async () => {
  await run(OLDER)
  await expect(findUnlistedLiveDaemon(dir)).resolves.toBe('older')
})

it('cannot rule out a daemon process whose endpoint is gone', async () => {
  const { socketPath, tokenPath } = endpoint(OLDER)
  const child = spawn(
    process.execPath,
    ['-e', "process.stdin.resume(); console.log('up')", 'daemon-entry', socketPath, tokenPath],
    { windowsHide: true }
  )
  try {
    // Its command line is only readable once it has really started.
    await once(child.stdout, 'data')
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
