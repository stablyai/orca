import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveDaemonUnixSocketPath } from '../../endpoint/publication/daemon-socket-endpoint-path'
import { classifyHandoverFailureDetail } from '../../launch/daemon-live-handover-gate'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { createPtySubprocess } from '../../pty-subprocess/pty-subprocess'
import { DaemonServer } from '../../server/daemon-server'
import type { RetiredMacDaemonJob } from './macos-retired-daemon-jobs'
import { isRetiredMacDaemonEndpointRetired } from './macos-retired-daemon-recovery'

describe('macOS retired launchd slot endpoint retirement verification', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it.skipIf(process.platform === 'win32')(
    'proves a primary-slot job retired via control-only hello without triggering idle shutdown on an idle replacement, and rejects spoofed/partial/wrong-token records',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-mac-slot-retire-'))
      tempDirs.push(dir)
      const canonicalSocketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
      const canonicalTokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
      const canonicalPidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)

      // Idle replacement daemon with ZERO connected clients — control-only hello must NOT trigger idle shutdown.
      let replacementIdleShutdown = false
      const replacement = new DaemonServer({
        socketPath: canonicalSocketPath,
        tokenPath: canonicalTokenPath,
        pidPath: canonicalPidPath,
        launchNonce: 'nonce-replacement',
        publishEndpointOwnership: (targetPidPath) =>
          publishDaemonPidFile(targetPidPath ?? canonicalPidPath, {
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            launchNonce: 'nonce-replacement'
          }),
        protocolVersion: PROTOCOL_VERSION,
        spawnSubprocess: (opts) => createPtySubprocess(opts),
        onIdleShutdown: () => {
          replacementIdleShutdown = true
        }
      })
      await replacement.start()

      try {
        const supersededPrimaryJob: RetiredMacDaemonJob = {
          service: 'gui/501/com.stablyai.orca.terminal.test.v74',
          protocolVersion: PROTOCOL_VERSION,
          pid: process.pid + 99_999,
          launchNonce: 'nonce-old-primary',
          socketPath: canonicalSocketPath,
          pidPath: canonicalPidPath,
          canonicalSocketPath,
          canonicalTokenPath,
          canonicalPidPath
        }

        // 1) Two consecutive checks (mirroring recoverJob's pre- and post-snapshot checks) must both return true
        //    while keeping the idle replacement alive with zero clients.
        expect(await isRetiredMacDaemonEndpointRetired(supersededPrimaryJob)).toBe(true)
        expect(await isRetiredMacDaemonEndpointRetired(supersededPrimaryJob)).toBe(true)
        expect(replacementIdleShutdown).toBe(false)

        // 2) Wrong or missing canonicalTokenPath must fail closed.
        const wrongTokenPath = join(dir, 'wrong.token')
        await writeFile(wrongTokenPath, 'not-the-real-token\n')
        expect(
          await isRetiredMacDaemonEndpointRetired({
            ...supersededPrimaryJob,
            canonicalTokenPath: wrongTokenPath
          })
        ).toBe(false)
        expect(
          await isRetiredMacDaemonEndpointRetired({
            ...supersededPrimaryJob,
            canonicalTokenPath: join(dir, 'missing.token')
          })
        ).toBe(false)

        // 3) Live owner itself and partial identity collisions (same pid or same launchNonce, or legacy missing launchNonce) must return false.
        const liveOwnerJob: RetiredMacDaemonJob = {
          ...supersededPrimaryJob,
          pid: process.pid,
          launchNonce: 'nonce-replacement'
        }
        expect(await isRetiredMacDaemonEndpointRetired(liveOwnerJob)).toBe(false)
        expect(
          await isRetiredMacDaemonEndpointRetired({
            ...supersededPrimaryJob,
            pid: process.pid,
            launchNonce: 'nonce-other'
          })
        ).toBe(false)
        expect(
          await isRetiredMacDaemonEndpointRetired({
            ...supersededPrimaryJob,
            pid: process.pid + 77_777,
            launchNonce: 'nonce-replacement'
          })
        ).toBe(false)

        // 4) Spoofed/half-rebound canonicalPidPath claiming another PID while liveOwnerJob serves canonicalSocketPath -> false.
        await writeFile(
          canonicalPidPath,
          JSON.stringify({
            pid: process.pid + 88_888,
            startedAtMs: 1_700_000_000_000,
            launchNonce: 'nonce-other'
          })
        )
        expect(await isRetiredMacDaemonEndpointRetired(liveOwnerJob)).toBe(false)

        // 5) Legacy PID file lacking launchNonce -> false.
        await writeFile(
          canonicalPidPath,
          JSON.stringify({ pid: process.pid, startedAtMs: 1_700_000_000_000 })
        )
        expect(await isRetiredMacDaemonEndpointRetired(supersededPrimaryJob)).toBe(false)

        // Restore canonicalPidPath to real replacement owner.
        await writeFile(
          canonicalPidPath,
          JSON.stringify({
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            launchNonce: 'nonce-replacement'
          })
        )

        // 6) Staging-born job (pidPath !== canonicalPidPath):
        //    - staging pidPath still present -> false
        //    - staging files gone, canonical owned by replacement -> true
        const stagingSocketPath = resolveDaemonUnixSocketPath(dir, '.ho-deadbeef.sock')
        const stagingPidPath = join(dir, '.ho-deadbeef.pid')
        const stagingJob: RetiredMacDaemonJob = {
          ...supersededPrimaryJob,
          labelSuffix: 'primary-ho',
          socketPath: stagingSocketPath,
          pidPath: stagingPidPath
        }
        await writeFile(
          stagingPidPath,
          JSON.stringify({ pid: stagingJob.pid, launchNonce: stagingJob.launchNonce })
        )
        expect(await isRetiredMacDaemonEndpointRetired(stagingJob)).toBe(false)
        await rm(stagingPidPath, { force: true })
        expect(await isRetiredMacDaemonEndpointRetired(stagingJob)).toBe(true)

        // 7) Staging-born job whose staging socket is still live -> false even if staging pidPath is gone.
        const liveStagingServer = new DaemonServer({
          socketPath: stagingSocketPath,
          tokenPath: join(dir, '.ho-deadbeef.tok'),
          protocolVersion: PROTOCOL_VERSION,
          spawnSubprocess: (opts) => createPtySubprocess(opts)
        })
        await liveStagingServer.start()
        try {
          expect(await isRetiredMacDaemonEndpointRetired(stagingJob)).toBe(false)
        } finally {
          await liveStagingServer.shutdown().catch(() => {})
        }

        // 8) Missing canonicalPidPath while canonicalSocketPath is still live -> false.
        await rm(canonicalPidPath, { force: true })
        expect(await isRetiredMacDaemonEndpointRetired(supersededPrimaryJob)).toBe(false)

        // 9) Replacement shuts down -> dead canonicalSocketPath with either different-owner canonicalPidPath or missing canonicalPidPath -> true.
        await replacement.shutdown()
        await writeFile(
          canonicalPidPath,
          JSON.stringify({
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            launchNonce: 'nonce-replacement'
          })
        )
        expect(await isRetiredMacDaemonEndpointRetired(supersededPrimaryJob)).toBe(true)
        await rm(canonicalPidPath, { force: true })
        expect(await isRetiredMacDaemonEndpointRetired(supersededPrimaryJob)).toBe(true)
        expect(replacementIdleShutdown).toBe(false)
      } finally {
        await replacement.shutdown().catch(() => {})
      }
    }
  )

  it('classifies staged launch failures into bounded details without letting child stderr hijack early exits', () => {
    expect(
      classifyHandoverFailureDetail(
        new Error('macOS launchd staged launch declined: bootstrap-refused'),
        'staged_launch'
      )
    ).toBe('staged_launch_bootstrap_refused')
    expect(
      classifyHandoverFailureDetail(
        new Error(
          'macOS launchd abandon failed (bootstrap-refused): launchd refused the terminal service'
        ),
        'staged_launch'
      )
    ).toBe('staged_launch_bootstrap_refused')
    expect(
      classifyHandoverFailureDetail(
        new Error('launchd refused the terminal service'),
        'staged_launch'
      )
    ).toBe('staged_launch_bootstrap_refused')
    expect(
      classifyHandoverFailureDetail(
        new Error('macOS launchd staged launch declined: prepare-failed'),
        'staged_launch'
      )
    ).toBe('staged_launch_prepare_failed')
    expect(
      classifyHandoverFailureDetail(
        new Error('macOS launchd fallback failed (deadline): This operation was aborted'),
        'staged_launch'
      )
    ).toBe('staged_launch_timeout')
    expect(
      classifyHandoverFailureDetail(
        new Error('macOS launchd staged launch declined: exited-before-ready'),
        'staged_launch'
      )
    ).toBe('staged_launch_exited_early')
    expect(
      classifyHandoverFailureDetail(new Error('Daemon startup timed out'), 'staged_launch')
    ).toBe('staged_launch_timeout')
    expect(
      classifyHandoverFailureDetail(
        new Error(
          'Daemon exited during startup with code 1\nDaemon stderr (tail):\nError: timed out waiting for something; timeout'
        ),
        'staged_launch'
      )
    ).toBe('staged_launch_exited_early')
    expect(
      classifyHandoverFailureDetail(new Error('unexpected staged failure'), 'staged_launch')
    ).toBe('staged_launch_failed')
  })
})
