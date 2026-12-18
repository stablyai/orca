import { rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as endpointProbe from '../../endpoint/publication/daemon-endpoint-probe'
import {
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
import * as daemonHealth from '../../health/daemon-health'
import {
  beginDaemonAdoption,
  DaemonEndpointOwnershipError,
  holdDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import {
  waitForDaemonEndpointAndProcessDeadStatus,
  waitForTargetProcessExit
} from '../../launch/daemon-endpoint-exit-wait'
import * as launchPaths from '../../launch/daemon-launch-paths'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import * as daemonLifecycleEvent from '../../observability/daemon-lifecycle-event'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive
} from './daemon-current-adapter'

function cleanupRelocatedSocketDir(dir: string): void {
  const uid = process.getuid?.()
  if (process.platform === 'win32' || uid === undefined) {
    return
  }
  const socketPath = getDaemonSocketPath(dir)
  const relocatedDir = dirname(socketPath)
  if (
    socketPath.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`) &&
    relocatedDir === shortDaemonSocketDir(dir, uid)
  ) {
    rmSync(socketPath, { force: true })
    try {
      rmdirSync(relocatedDir)
    } catch {
      // Ignore ENOENT/ENOTEMPTY.
    }
  }
}

it('retains live owners across idle [B, missing] waits, lease mismatches, [B, X, A] reprobes, and unknown-owner reprobe ENOENT', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-idle-lease-guards-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  const pidPath = getDaemonPidPath(dir)
  try {
    // 1) Idle exit wait seeing live B then missing [B, missing] returns 'replaced' (never 'exited')
    //    and reports B via onLiveOwner.
    const liveB = { pid: 9_501, startedAtMs: 2_000, launchNonce: 'r44-idle-B' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, liveB)
    const kill1 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === 9_500) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const probe1 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    const observed1: unknown[] = []
    try {
      const status = await waitForDaemonEndpointAndProcessDeadStatus(
        socketPath,
        pidPath,
        9_500,
        50,
        {
          onLiveOwner: (owner) => {
            observed1.push(owner)
            rmSync(pidPath, { force: true })
          }
        }
      )
      expect(status).toBe('replaced')
      expect(observed1).toEqual([expect.objectContaining(liveB)])
    } finally {
      kill1.mockRestore()
      probe1.mockRestore()
    }

    // 2) holdDaemonAdoptionLease for child A authenticates live B -> notifies onLiveOwnerObserved(B)
    //    before throwing DaemonEndpointOwnershipError.
    const childA = { pid: 9_502, startedAtMs: 1_000, launchNonce: 'r44-child-A' }
    const actualB = { pid: 9_503, startedAtMs: 2_000, launchNonce: 'r44-actual-B' }
    const fakeClient = new DaemonClient({ socketPath, tokenPath })
    const connSpy = vi.spyOn(fakeClient, 'ensureConnected').mockResolvedValue(undefined)
    const idSpy = vi.spyOn(fakeClient, 'getDaemonIdentity').mockReturnValue(actualB)
    const discSpy = vi.spyOn(fakeClient, 'disconnect').mockImplementation(() => {})
    const leaseObserved: unknown[] = []
    try {
      await expect(
        holdDaemonAdoptionLease(
          { launchNonce: childA.launchNonce, observedIdentity: childA, shutdown: async () => {} },
          {
            socketPath,
            tokenPath,
            pidPath,
            connectedClient: fakeClient,
            expectedIdentity: childA,
            onLiveOwnerObserved: (owner) => void leaseObserved.push(owner)
          }
        )
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(leaseObserved).toEqual([actualB])
    } finally {
      connSpy.mockRestore()
      idSpy.mockRestore()
      discSpy.mockRestore()
    }

    // 3) PID reads [B, X, A] with authenticated X retain ALL THREE (B, X, A) on failed reprobe.
    const incB = { pid: 9_510, startedAtMs: 1_000, launchNonce: 'r44-inc-B' }
    const authX = { pid: 9_511, startedAtMs: 2_000, launchNonce: 'r44-auth-X' }
    const pidA = { pid: 9_512, startedAtMs: 3_000, launchNonce: 'r44-pid-A' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, pidA)
    const retained3: unknown[] = []
    await expect(
      prepareDaemonReplacement({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        entryPath: '/entry',
        recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
        attributedReason: null,
        initialOwner: incB,
        adoptionIdentity: authX,
        releaseAdoptionClient: () => {},
        takeAdoptionClient: () => null,
        preserveDaemon: async () => {
          throw new Error('reprobe failed')
        },
        launchNonce: 'r44-3-next',
        onIncumbentReplaced: (id, d) => {
          if (id && d?.unprovenLiveOwner) {
            retained3.push(id)
          }
        }
      })
    ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
    expect(retained3).toEqual([incB, authX, expect.objectContaining(pidA)])

    // 4) Both PID reads and adoptionIdentity are null for known live B; reprobe ENOENT after
    //    (a) 0 live sessions or (b) pty-spawn-unhealthy with unknown session count converts to
    //    DaemonEndpointOwnershipError and emits NO false died_respawn.
    for (const variant of ['zero-sessions', 'pty-spawn-unhealthy'] as const) {
      const knownB = { pid: 9_520, startedAtMs: 2_000, launchNonce: `r44-known-${variant}` }
      await rm(pidPath, { force: true })
      const healthSpy = vi
        .spyOn(daemonHealth, 'checkDaemonHealth')
        .mockResolvedValue(variant === 'zero-sessions' ? 'unreachable' : 'pty-spawn-unhealthy')
      const sessionsSpy = vi
        .spyOn(launchPaths, 'getAliveDaemonSessionCount')
        .mockResolvedValue(variant === 'zero-sessions' ? 0 : null)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const trackSpy = vi
        .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
        .mockImplementation(() => {})
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
          const preserved = await prepareDaemonReplacement({
            runtimeDir: dir,
            socketPath,
            tokenPath,
            entryPath: '/entry',
            recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
            attributedReason: null,
            initialOwner: null,
            knownOwner,
            adoptionIdentity: null,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            },
            launchNonce: `r44-next-${variant}`,
            onIncumbentReplaced
          })
          return preserved ?? { launchNonce: 'unexpected', shutdown: async () => {} }
        }
      })
      try {
        noteDaemonIncarnationObservedLive(spawner, knownB)
        const respawn = createCurrentDaemonRespawnHandler(spawner, () => knownB)
        await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
        expect(trackSpy).not.toHaveBeenCalled()
      } finally {
        healthSpy.mockRestore()
        sessionsSpy.mockRestore()
        warnSpy.mockRestore()
        trackSpy.mockRestore()
      }
    }

    // 5) Round 45 (1): Idle wait sees a new nonce on a REUSED PID before pidPath vanishes ->
    //    returns 'replaced' and reports B via onLiveOwner.
    const expectedA = { pid: 9_530, startedAtMs: 1_000, launchNonce: 'r45-old-A' }
    const reusedPidB = { pid: 9_530, startedAtMs: 2_000, launchNonce: 'r45-reused-B' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, reusedPidB)
    const kill5 = vi.spyOn(process, 'kill').mockReturnValue(true)
    const probe5 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    const observed5: unknown[] = []
    try {
      const status = await waitForDaemonEndpointAndProcessDeadStatus(
        socketPath,
        pidPath,
        expectedA.pid,
        50,
        {
          expectedOwner: expectedA,
          onLiveOwner: (owner) => {
            observed5.push(owner)
            rmSync(pidPath, { force: true })
          }
        }
      )
      expect(status).toBe('replaced')
      expect(observed5).toEqual([expect.objectContaining(reusedPidB)])
    } finally {
      kill5.mockRestore()
      probe5.mockRestore()
    }

    // 6) Round 45 (4): waitForTargetProcessExit short-circuits on the first proven ESRCH
    //    even if a subsequent probe would see PID reuse.
    let kill6Calls = 0
    const kill6 = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (++kill6Calls === 1) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    try {
      expect(await waitForTargetProcessExit(9_540, expectedA, 50)).toBe(true)
      expect(kill6Calls).toBe(1)
    } finally {
      kill6.mockRestore()
    }

    // 7) Round 45 (2): beginDaemonAdoption and holdDaemonAdoptionLease retain authenticated
    //    control owner B when the stream socket fails right after control hello.
    const streamFailB = { pid: 9_550, startedAtMs: 2_500, launchNonce: 'r45-stream-fail-B' }
    const childExpected = { pid: 9_551, startedAtMs: 3_000, launchNonce: 'r45-child-expected' }
    await rm(socketPath, { force: true })
    await writeFile(tokenPath, 'r45-test-token')
    const server = createServer((sock) => {
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const nl = buf.indexOf('\n')
        if (nl === -1) {
          return
        }
        const msg: { role?: string } = JSON.parse(buf.slice(0, nl))
        if (msg.role === 'control') {
          sock.write(
            `${JSON.stringify({ type: 'hello', ok: true, daemonIdentity: streamFailB })}\n`
          )
        } else {
          sock.destroy()
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(socketPath, resolve))
    try {
      const adoptObserved: unknown[] = []
      const adopted = await beginDaemonAdoption(
        socketPath,
        tokenPath,
        pidPath,
        Number.MAX_SAFE_INTEGER,
        (owner) => void adoptObserved.push(owner)
      )
      expect(adopted.adoptionIdentity).toEqual(expect.objectContaining(streamFailB))
      expect(adoptObserved).toEqual([expect.objectContaining(streamFailB)])

      const leaseObserved2: unknown[] = []
      await expect(
        holdDaemonAdoptionLease(
          {
            launchNonce: childExpected.launchNonce,
            observedIdentity: childExpected,
            shutdown: async () => {}
          },
          {
            socketPath,
            tokenPath,
            pidPath,
            expectedIdentity: childExpected,
            onLiveOwnerObserved: (owner) => void leaseObserved2.push(owner)
          }
        )
      ).rejects.toThrow()
      expect(leaseObserved2).toEqual([expect.objectContaining(streamFailB)])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
