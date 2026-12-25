import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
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

it('reconciles the approved primary only after its PID exits even when both files are gone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-stop-'))
  const child = spawn(process.execPath, ['-e', ''], { windowsHide: true })
  try {
    const pid = child.pid!
    const approved = JSON.stringify([false, PROTOCOL_VERSION, pid, 1_700_000_000_000, 'draining'])
    const exits: unknown[] = []
    await stopLocalTerminalDaemons(root, [approved], (protocol, identity) => {
      exits.push({ protocol, identity, status: inspectProcessLiveness(pid).status })
    })
    expect(exits).toEqual([
      {
        protocol: PROTOCOL_VERSION,
        identity: { pid, startedAtMs: 1_700_000_000_000, launchNonce: 'draining' },
        status: 'exited'
      }
    ])
  } finally {
    child.kill()
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps an unlisted process pending until its exit even when a replacement needs approval', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { windowsHide: true })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const target = JSON.stringify([false, PROTOCOL_VERSION, child.pid, 1, 'original'])
  const replacement = JSON.stringify([false, PROTOCOL_VERSION, process.pid, 2, 'replacement'])
  const exits: string[] = []
  const reconcile = (listed: string) =>
    reconcileTerminalDaemonExits([target], [listed], (_, owner) => {
      exits.push(owner.launchNonce)
    })
  try {
    await reconcile(JSON.stringify([false, PROTOCOL_VERSION, child.pid, 1, 'original', 'boot:1']))
    const restarted = JSON.stringify([false, PROTOCOL_VERSION, child.pid, 2, 'original', 'boot:1'])
    await expect(reconcile(restarted)).rejects.toThrow('Could not confirm')
    await expect(reconcile(replacement)).rejects.toThrow('Could not confirm')
    expect(exits).toEqual([])
    child.stdin.end()
    await exited
    await reconcile(replacement)
    expect(exits).toEqual(['original'])
  } finally {
    child.kill()
  }
})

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
