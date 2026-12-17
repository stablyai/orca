import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WILL_QUIT_TEARDOWN_DEADLINE_MS } from '../../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { daemonRuntimeDirFor } from '../../endpoint/publication/daemon-runtime-dir'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath, getDaemonTokenPath } from '../../launch/daemon-spawner'
import { stopLocalTerminalDaemonsForCompleteQuit } from '../../launch/complete-quit-daemon-stop'
import type {
  ProviderRelayAttachResult,
  ProviderRelaySpawnResult
} from '../../protocol/daemon-provider-relay-protocol'
import { DaemonRelayServer } from '../../server/daemon-relay-server'
import { DaemonClient } from '../../transport/client/daemon-client'

it.runIf(process.platform === 'win32')(
  'complete quit stops a local daemon and its armed ACP agent even when session listing stalls',
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-complete-quit-'))
    const runtimeDir = daemonRuntimeDirFor(profile)
    await mkdir(runtimeDir, { recursive: true })
    const socketPath = getDaemonSocketPath(runtimeDir)
    const tokenPath = getDaemonTokenPath(runtimeDir)
    const server = new DaemonRelayServer({ socketPath, tokenPath, providerSpawn: true })
    const client = new DaemonClient({ socketPath, tokenPath })
    const request = DaemonClient.prototype.request
    const listStall = vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
      this: DaemonClient,
      type,
      ...args
    ) {
      return type === 'listSessions'
        ? new Promise<never>(() => {})
        : request.call(this, type, ...args)
    })
    try {
      await server.start()
      await client.ensureConnected()
      const result = await client.request<ProviderRelaySpawnResult>('relaySpawn', {
        spec: {
          command: process.execPath,
          args: ['-e', 'setInterval(() => {}, 1000)'],
          cwd: profile,
          env: { SystemRoot: process.env.SystemRoot ?? '' },
          ownerExecutable: join(profile, 'orca-provider-exec')
        },
        chatKey: 'bot:complete-quit',
        agent: 'acp:dsh'
      })
      if (!('relayId' in result)) {
        throw new Error(`Could not start the test ACP relay: ${JSON.stringify(result)}`)
      }
      const attached = await client.request<ProviderRelayAttachResult>('relayAttach', {
        relayId: result.relayId,
        fromSeq: 0
      })
      expect(attached.exit).toBeNull()
      await client.request('relayDetach', {
        relayId: result.relayId,
        policy: { idleStopMs: null, markers: [], open: {} }
      })
      client.disconnect()

      await stopLocalTerminalDaemonsForCompleteQuit(
        profile,
        // ast-grep-ignore: test-no-wall-clock -- The real daemon and child use the desktop quit deadline.
        Date.now() + WILL_QUIT_TEARDOWN_DEADLINE_MS
      )

      expect(endpointIsProvenDead(await probeSocketConnect(socketPath))).toBe(true)
      expect(() => process.kill(result.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
    } finally {
      listStall.mockRestore()
      client.disconnect()
      await server.shutdown()
      await rm(profile, { recursive: true, force: true })
    }
  },
  // Native process setup is outside the desktop's daemon shutdown deadline.
  30_000
)

// The real daemon and child use two bounded shutdown attempts before cleanup.
it('reports an unconfirmed quit after the daemon endpoint closes but its PID is still alive', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-draining-daemon-'))
  const runtimeDir = daemonRuntimeDirFor(profile)
  await mkdir(runtimeDir, { recursive: true })
  const socketPath = getDaemonSocketPath(runtimeDir)
  const server = new DaemonRelayServer({ socketPath, tokenPath: getDaemonTokenPath(runtimeDir) })
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { windowsHide: true })
  const exited = once(child, 'exit')
  const getDaemonIdentity = DaemonClient.prototype.getDaemonIdentity
  // Keep the real endpoint and signal checks while modeling an out-of-process daemon still draining.
  const identity = vi
    .spyOn(DaemonClient.prototype, 'getDaemonIdentity')
    .mockImplementation(function (this: DaemonClient) {
      const owner = getDaemonIdentity.call(this)
      return owner && child.pid ? { ...owner, pid: child.pid } : owner
    })
  try {
    await server.start()
    await expect(
      // ast-grep-ignore: test-no-wall-clock -- The real daemon transport and child use this quit deadline.
      stopLocalTerminalDaemonsForCompleteQuit(profile, Date.now() + 8_000)
    ).rejects.toThrow('Could not confirm the daemon exited after requesting shutdown')
    expect(endpointIsProvenDead(await probeSocketConnect(socketPath))).toBe(true)
    expect(child.exitCode).toBeNull()
    expect(child.pid).toBeDefined()
    if (child.pid !== undefined) {
      await expect(
        // ast-grep-ignore: test-no-wall-clock -- The unlinked daemon still has a real process to query.
        stopLocalTerminalDaemonsForCompleteQuit(profile, Date.now() + 2_000, new Set([child.pid]))
      ).rejects.toThrow('Could not confirm the daemon exited after requesting shutdown')
    }
  } finally {
    identity.mockRestore()
    child.stdin.end()
    await exited
    await server.shutdown()
    await rm(profile, { recursive: true, force: true })
  }
}, 30_000)
