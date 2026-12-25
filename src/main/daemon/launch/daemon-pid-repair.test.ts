import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DaemonRelayServer } from '../server/daemon-relay-server'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { reconcileDaemonPidOwnership } from './daemon-endpoint-adoption'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  replaceDaemonPidFile
} from './daemon-spawner'

it('only repairs the exact record observed before metadata collection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-repair-'))
  const path = join(dir, 'daemon.pid')
  const owner = { pid: 21, startedAtMs: 1, launchNonce: 'observed' }
  const replacement = '{"pid":21,"startedAtMs":1,"launchNonce":"replacement"}'
  try {
    await writeFile(path, replacement)
    expect(replaceDaemonPidFile(path, owner, null)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(replacement)
    expect(replaceDaemonPidFile(path, owner, '{"pid":19}')).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(replacement)
    expect(replaceDaemonPidFile(path, owner, replacement)).toBe(true)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(owner)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps an already published successor when a cached connection still identifies its predecessor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-repair-'))
  const pidPath = getDaemonPidPath(dir)
  const endpoint = {
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir),
    protocolVersion: PROTOCOL_VERSION
  }
  const owner = { pid: process.pid, startedAtMs: 1_700_000_000_000, launchNonce: 'successor' }
  const server = new DaemonRelayServer({ ...endpoint, ...owner, pidPath })
  try {
    await server.start()
    await writeFile(pidPath, JSON.stringify(owner))
    const cached = { ...owner, launchNonce: 'predecessor' }
    await reconcileDaemonPidOwnership({ ...endpoint, getDaemonIdentity: () => cached }, pidPath)
    expect(await readFile(pidPath, 'utf8')).toBe(JSON.stringify(owner))
    await writeFile(pidPath, JSON.stringify(cached))
    await reconcileDaemonPidOwnership({ ...endpoint, getDaemonIdentity: () => owner }, pidPath)
    expect(JSON.parse(await readFile(pidPath, 'utf8'))).toMatchObject(owner)
  } finally {
    await server.shutdown()
    await rm(dir, { recursive: true, force: true })
  }
})
