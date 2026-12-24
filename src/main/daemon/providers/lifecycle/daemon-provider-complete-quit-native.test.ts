import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WILL_QUIT_TEARDOWN_DEADLINE_MS } from '../../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { daemonRuntimeDirFor } from '../../endpoint/publication/daemon-runtime-dir'
import * as daemonPidIdentity from '../../endpoint/identity/daemon-pid-identity'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath, getDaemonTokenPath } from '../../launch/daemon-spawner'
import { stopLocalTerminalDaemonsForCompleteQuit } from '../../launch/complete-quit-daemon-stop'
import {
  observeDaemon,
  type DaemonObservations
} from '../../launch/complete-quit-daemon-observation'
import type {
  ProviderRelayAttachResult,
  ProviderRelaySpawnResult
} from '../../protocol/daemon-provider-relay-protocol'
import { DaemonRelayServer } from '../../server/daemon-relay-server'
import { DaemonRequestTimeoutError } from '../../protocol/daemon-errors'
import { DaemonClient } from '../../transport/client/daemon-client'

it.runIf(process.platform === 'win32')(
  'complete quit stops the armed ACP agent and leaves its exit available when session listing stalls',
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-complete-quit-'))
    const runtimeDir = daemonRuntimeDirFor(profile)
    await mkdir(runtimeDir, { recursive: true })
    const socketPath = getDaemonSocketPath(runtimeDir)
    const tokenPath = getDaemonTokenPath(runtimeDir)
    const retired = Promise.withResolvers<void>()
    const server = new DaemonRelayServer({
      socketPath,
      tokenPath,
      providerSpawn: true,
      onIdleShutdown: () => retired.resolve()
    })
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

      await expect(
        stopLocalTerminalDaemonsForCompleteQuit(
          profile,
          // ast-grep-ignore: test-no-wall-clock -- The real daemon and child use the desktop quit deadline.
          Date.now() + WILL_QUIT_TEARDOWN_DEADLINE_MS
        )
      ).rejects.toThrow('Could not confirm the daemon exited after requesting shutdown')
      expect(() => process.kill(result.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
      await client.ensureConnected()
      const replay = await client.request<ProviderRelayAttachResult>('relayAttach', {
        relayId: result.relayId,
        fromSeq: 0
      })
      expect(replay.exit).not.toBeNull()
      client.disconnect()
      await retired.promise
      expect(endpointIsProvenDead(await probeSocketConnect(socketPath))).toBe(true)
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
  const tokenPath = getDaemonTokenPath(runtimeDir)
  const launchNonce = 'complete-quit-drain'
  // ast-grep-ignore: test-no-wall-clock -- Identity checks compare with the real child process start.
  const startedAtMs = Date.now()
  const server = new DaemonRelayServer({ socketPath, tokenPath, launchNonce, startedAtMs })
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { windowsHide: true })
  const exited = once(child, 'exit')
  const inspectDaemonProcessIdentity = daemonPidIdentity.inspectDaemonProcessIdentity
  // Only the identity is simulated. The child still has to pass the real PID liveness checks.
  const inspection = vi
    .spyOn(daemonPidIdentity, 'inspectDaemonProcessIdentity')
    .mockImplementation((pid, ...args) =>
      pid === child.pid ? Promise.resolve('match') : inspectDaemonProcessIdentity(pid, ...args)
    )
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
      stopLocalTerminalDaemonsForCompleteQuit(profile, Date.now() + 14_000)
    ).rejects.toThrow()
    expect(endpointIsProvenDead(await probeSocketConnect(socketPath))).toBe(true)
    expect(child.exitCode).toBeNull()
    expect(child.pid).toBeDefined()
    if (child.pid !== undefined) {
      const observed: DaemonObservations = new Map()
      observeDaemon(observed, { pid: child.pid, startedAtMs, launchNonce, socketPath, tokenPath })
      await expect(
        // ast-grep-ignore: test-no-wall-clock -- The unlinked daemon still has a real process to query.
        stopLocalTerminalDaemonsForCompleteQuit(profile, Date.now() + 4_000, observed)
      ).rejects.toThrow()
    }
  } finally {
    identity.mockRestore()
    inspection.mockRestore()
    child.stdin.end()
    await exited
    await server.shutdown()
    await rm(profile, { recursive: true, force: true })
  }
}, 30_000)

// The real exit wait runs its full five seconds before the final identity check.
it('confirms the quit when another process takes the daemon PID during the exit wait', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-reused-pid-'))
  const runtimeDir = daemonRuntimeDirFor(profile)
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { windowsHide: true })
  const exited = once(child, 'exit')
  // The OS cannot be told to reuse a PID, so only the identity answer changes.
  const inspection = vi
    .spyOn(daemonPidIdentity, 'inspectDaemonProcessIdentity')
    .mockResolvedValueOnce('match')
    .mockResolvedValue('mismatch')
  try {
    if (child.pid === undefined) {
      throw new Error('The test process did not start')
    }
    const observed: DaemonObservations = new Map()
    observeDaemon(observed, {
      pid: child.pid,
      startedAtMs: null,
      launchNonce: null,
      socketPath: getDaemonSocketPath(runtimeDir),
      tokenPath: getDaemonTokenPath(runtimeDir)
    })
    await stopLocalTerminalDaemonsForCompleteQuit(
      profile,
      // ast-grep-ignore: test-no-wall-clock -- The exit wait polls a real process.
      Date.now() + WILL_QUIT_TEARDOWN_DEADLINE_MS,
      observed
    )
    expect(observed.size).toBe(0)
    expect(child.exitCode).toBeNull()
  } finally {
    inspection.mockRestore()
    child.stdin.end()
    await exited
    await rm(profile, { recursive: true, force: true })
  }
}, 30_000)

// The real daemon transport is allowed to finish draining after the simulated request timeout.
it('keeps checking for daemon exit after the shutdown request times out', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-quit-timeout-'))
  const runtimeDir = daemonRuntimeDirFor(profile)
  await mkdir(runtimeDir, { recursive: true })
  const socketPath = getDaemonSocketPath(runtimeDir)
  const server = new DaemonRelayServer({ socketPath, tokenPath: getDaemonTokenPath(runtimeDir) })
  const request = DaemonClient.prototype.request
  let delayedRequest: ReturnType<typeof setTimeout> | undefined
  const timeout = vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
    this: DaemonClient,
    type,
    ...args
  ) {
    if (type !== 'shutdownIfIdle') {
      return request.call(this, type, ...args)
    }
    // The daemon receives the original request after the caller has stopped waiting for its reply.
    delayedRequest = setTimeout(() => {
      void request.call(this, type, ...args).catch(() => {})
    }, 100)
    return Promise.reject(new DaemonRequestTimeoutError('The shutdown reply timed out'))
  })
  try {
    await server.start()
    await stopLocalTerminalDaemonsForCompleteQuit(
      profile,
      // ast-grep-ignore: test-no-wall-clock -- The bound covers a real local socket and process checks.
      Date.now() + 8_000
    ).catch(() => {
      // This in-process fixture can retire its endpoint but cannot exit the test process.
    })
    expect(endpointIsProvenDead(await probeSocketConnect(socketPath))).toBe(true)
  } finally {
    clearTimeout(delayedRequest)
    timeout.mockRestore()
    await server.shutdown()
    await rm(profile, { recursive: true, force: true })
  }
}, 30_000)
