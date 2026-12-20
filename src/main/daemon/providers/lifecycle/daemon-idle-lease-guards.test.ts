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
  holdDaemonAdoptionLease,
  reconcileDaemonPidOwnership
} from '../../launch/daemon-endpoint-adoption'
import {
  waitForDaemonEndpointAndProcessDeadStatus,
  waitForShutdownExitOrTakeover,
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

it('retains live owners across idle [B, missing] waits, lease mismatches, and unknown-owner reprobe ENOENT', async () => {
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
    const isConnSpy = vi.spyOn(fakeClient, 'isConnected').mockReturnValue(true)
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
      isConnSpy.mockRestore()
      connSpy.mockRestore()
      idSpy.mockRestore()
      discSpy.mockRestore()
    }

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

      // 8) Round 46 (1, 2, 3): Disconnected client reused by holdDaemonAdoptionLease,
      //    reconcileDaemonPidOwnership authenticating canonical B on mismatch with A,
      //    and getAliveDaemonSessionCount failing on stream all report live B.
      const disconnectedClient = new DaemonClient({ socketPath, tokenPath })
      const reuseObserved: unknown[] = []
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
            connectedClient: disconnectedClient,
            expectedIdentity: childExpected,
            onLiveOwnerObserved: (owner) => void reuseObserved.push(owner)
          }
        )
      ).rejects.toThrow()
      expect(reuseObserved).toEqual([expect.objectContaining(streamFailB)])

      const reconcileObserved: unknown[] = []
      const fakeClientA = {
        getDaemonIdentity: () => childExpected,
        socketPath,
        tokenPath,
        protocolVersion: 74
      }
      await rm(pidPath, { force: true })
      await reconcileDaemonPidOwnership(
        fakeClientA,
        pidPath,
        (owner) => void reconcileObserved.push(owner)
      )
      expect(reconcileObserved).toEqual([expect.objectContaining(streamFailB)])

      const sessionObserved: unknown[] = []
      expect(
        await launchPaths.getAliveDaemonSessionCount(
          socketPath,
          tokenPath,
          Number.MAX_SAFE_INTEGER,
          undefined,
          (owner) => void sessionObserved.push(owner)
        )
      ).toBeNull()
      expect(sessionObserved).toEqual([expect.objectContaining(streamFailB)])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    // 9) Round 46 (4): waitForShutdownExitOrTakeover caches first proven ESRCH across
    //    connected -> ESRCH -> missing with unrelated PID reuse (exits immediately, no 5s timeout).
    const r46TargetA = { pid: 9_560, startedAtMs: 1_000, launchNonce: 'r46-target-A' }
    await rm(pidPath, { force: true })
    let probe9Calls = 0
    const probe9 = vi
      .spyOn(endpointProbe, 'probeSocketConnect')
      .mockImplementation(async () => (++probe9Calls === 1 ? 'connected' : 'missing'))
    let kill9Calls = 0
    const kill9 = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (++kill9Calls === 1) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    try {
      const result = await waitForShutdownExitOrTakeover(
        socketPath,
        pidPath,
        r46TargetA.pid,
        r46TargetA,
        50,
        {
          waitForProcessExit: true
        }
      )
      expect(result).toEqual({ status: 'exited', targetExited: true })
    } finally {
      probe9.mockRestore()
      kill9.mockRestore()
    }

    // 10) Round 47 (2, 4): checkDaemonHealth hello-then-close reports B; waitForShutdownExitOrTakeover carries
    //     ESRCH exit proof from isDaemonProcessConfirmedExited across PID reuse when pidPath has live B.
    const r47HealthB = { pid: 9_570, startedAtMs: 2_000, launchNonce: 'r47-health-B' }
    await rm(socketPath, { force: true })
    await writeFile(tokenPath, 'r47-token')
    const healthSrv = createServer((sock) => {
      sock.once('data', () => {
        sock.write(`${JSON.stringify({ type: 'hello', ok: true, daemonIdentity: r47HealthB })}\n`)
        sock.end()
      })
    })
    await new Promise<void>((resolve) => healthSrv.listen(socketPath, resolve))
    try {
      const healthObserved: unknown[] = []
      expect(
        await daemonHealth.checkDaemonHealth(
          socketPath,
          tokenPath,
          (owner) => void healthObserved.push(owner)
        )
      ).toBe('unreachable')
      expect(healthObserved).toEqual([expect.objectContaining(r47HealthB)])
    } finally {
      await new Promise<void>((resolve) => healthSrv.close(() => resolve()))
    }

    await rm(socketPath, { force: true })

    let kill10bCalls = 0
    const kill10b = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === r46TargetA.pid && ++kill10bCalls === 1) {
        publishDaemonPidFile(pidPath, r47HealthB)
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const probe10b = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    await rm(pidPath, { force: true })
    try {
      const res = await waitForShutdownExitOrTakeover(
        socketPath,
        pidPath,
        r46TargetA.pid,
        r46TargetA,
        50,
        { waitForProcessExit: true }
      )
      expect(res).toEqual({
        status: 'replaced',
        targetExited: true,
        observedLiveOwner: expect.objectContaining(r47HealthB)
      })
    } finally {
      kill10b.mockRestore()
      probe10b.mockRestore()
    }

    // 11) Round 48 (2, 3): pid: 0 is rejected by health hello and PID repair; ESRCH in first PID-file read
    //     carries into targetExited across unrelated PID reuse on [A, B].
    const r48IncA = { pid: 9_580, startedAtMs: 1_000, launchNonce: 'r48-inc-A' }
    const r48AdoptedB = { pid: 9_581, startedAtMs: 2_000, launchNonce: 'r48-adopted-B' }
    await rm(socketPath, { force: true })
    await rm(pidPath, { force: true })
    await writeFile(pidPath, JSON.stringify({ pid: 0, startedAtMs: 1_000, launchNonce: 'bad-0' }))
    const badZeroObs: unknown[] = []
    await reconcileDaemonPidOwnership(
      { getDaemonIdentity: () => r48IncA, socketPath, tokenPath, protocolVersion: 74 },
      pidPath,
      (o) => void badZeroObs.push(o)
    )
    expect(badZeroObs).toEqual([])

    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, r48IncA)
    let kill11Calls = 0
    const kill11 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === r48IncA.pid && ++kill11Calls === 1) {
        rmSync(pidPath, { force: true })
        publishDaemonPidFile(pidPath, r48AdoptedB)
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const probe11 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    try {
      const res11 = await waitForShutdownExitOrTakeover(
        socketPath,
        pidPath,
        r48IncA.pid,
        r48IncA,
        50,
        { waitForProcessExit: true }
      )
      expect(res11).toEqual({
        status: 'replaced',
        targetExited: true,
        observedLiveOwner: expect.objectContaining(r48AdoptedB)
      })
    } finally {
      kill11.mockRestore()
      probe11.mockRestore()
    }

    // 12) Intentional stale_bundle replacement where the idle daemon begins self-retirement right
    //     after client disconnect (pidPath unlinked, control hello caught mid-shutdown, socket now
    //     proven dead): prepareDaemonReplacement falls through cleanly instead of throwing
    //     DaemonEndpointOwnershipError (respawn_refused) and attributes stale_bundle (no died_respawn).
    const staleOld = { pid: 9_590, startedAtMs: 1_000, launchNonce: 'stale-self-retire-old' }
    const freshNew = { pid: 9_591, startedAtMs: 2_000, launchNonce: 'stale-self-retire-new' }
    await rm(pidPath, { force: true })
    await rm(socketPath, { force: true })
    const kill12 = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    const probe12 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    const health12 = vi.spyOn(daemonHealth, 'checkDaemonHealth').mockResolvedValue('unreachable')
    const sessions12 = vi.spyOn(launchPaths, 'getAliveDaemonSessionCount').mockResolvedValue(null)
    const trackRetired12 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const trackRefused12 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRespawnRefused')
      .mockImplementation(() => {})
    const trackReplaced12 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonReplaced')
      .mockImplementation(() => {})
    const spawner12 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (
        _s,
        _t,
        _p,
        _n,
        _sig,
        _r,
        _c,
        replaceReason,
        onIncumbentReplaced,
        knownOwner
      ) => {
        const preserved = await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: replaceReason ?? null,
          initialOwner: null,
          knownOwner,
          adoptionIdentity: staleOld,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          },
          launchNonce: freshNew.launchNonce,
          onIncumbentReplaced
        })
        return (
          preserved ?? {
            launchNonce: freshNew.launchNonce,
            observedIdentity: freshNew,
            shutdown: async () => {}
          }
        )
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawner12, staleOld)
      const respawn12 = createCurrentDaemonRespawnHandler(spawner12, () => staleOld)
      await expect(respawn12('stale_bundle')).resolves.toBeUndefined()
      expect(trackRefused12).not.toHaveBeenCalled()
      expect(trackRetired12).not.toHaveBeenCalled()
      expect(trackReplaced12).toHaveBeenCalledWith('stale_bundle', 0)
    } finally {
      kill12.mockRestore()
      probe12.mockRestore()
      health12.mockRestore()
      sessions12.mockRestore()
      trackRetired12.mockRestore()
      trackRefused12.mockRestore()
      trackReplaced12.mockRestore()
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
