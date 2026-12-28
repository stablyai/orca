import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { daemonRuntimeDirFor, relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { DaemonRelayServer } from '../server/daemon-relay-server'
import { DaemonClient } from '../transport/client/daemon-client'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import {
  isLocalTerminalDaemonLive,
  listLocalTerminalDaemonTargets,
  reconcileTerminalDaemonExits,
  stopLocalTerminalDaemons
} from './local-terminal-daemon-stop'

it.skipIf(process.platform !== 'linux')(
  'accepts exit evidence for a recycled PID even after the endpoint files disappear',
  async () => {
    const target = JSON.stringify([
      false,
      PROTOCOL_VERSION,
      process.pid,
      1,
      'original',
      'previous-boot:1'
    ])
    const exited: string[] = []
    await reconcileTerminalDaemonExits([target], [], (_, owner) => exited.push(owner.launchNonce))
    expect(exited).toEqual(['original'])
  }
)

it('uninstall refuses an unapproved relay and a replacement behind the approved PID record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-stop-'))
  const dir = relayRuntimeDirFor(daemonRuntimeDirFor(root))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  const pidPath = getDaemonPidPath(dir)
  const startedAtMs = 1_700_000_000_000
  const server = new DaemonRelayServer({
    socketPath,
    tokenPath,
    pidPath,
    startedAtMs,
    launchNonce: 'replacement'
  })
  const client = new DaemonClient({ socketPath, tokenPath })
  const publish = (launchNonce: string) =>
    writeFile(pidPath, JSON.stringify({ pid: process.pid, startedAtMs, launchNonce }))
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await server.start()
    await client.ensureConnected()
    await publish('original')
    await expect(stopLocalTerminalDaemons(root, [])).rejects.toThrow()
    const targets = await listLocalTerminalDaemonTargets(root)
    const approved = [true, PROTOCOL_VERSION, process.pid, startedAtMs, 'replacement']
    expect(JSON.parse(targets[0]).slice(0, 5)).toEqual(approved)
    const stale = JSON.stringify([true, PROTOCOL_VERSION, process.pid, startedAtMs, 'original'])
    await expect(stopLocalTerminalDaemons(root, [stale])).rejects.toThrow()
    await expect(client.request('listSessions', undefined)).resolves.toMatchObject({ sessions: [] })

    await publish('replacement')
    await stopLocalTerminalDaemons(root, [JSON.stringify(approved)])
    expect(await isLocalTerminalDaemonLive(root)).toBe(false)
  } finally {
    client.disconnect()
    await server.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})
