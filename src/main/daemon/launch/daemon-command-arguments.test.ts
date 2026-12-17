import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AutomaticWorkRunMarker } from '../admission/automatic-work-run-marker-store'
import { DaemonProcessGrowthMonitor } from '../admission/daemon-process-growth-monitor'
import { TerminalSpawnGate } from '../admission/terminal-spawn-gate'
import { parseArgs } from './daemon-command-arguments'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import { liveHandoverDeclineReason } from './daemon-live-handover'
import { takeOrcadSupervisorChannel } from '../../orcad/host-lifecycle/orcad-supervisor-channel'
import {
  ORCA_SERVE_CANDIDATE_TXN_ENV,
  ORCA_SERVE_SUPERVISOR_IPC_ENV,
  ORCAD_SUPERVISOR_IPC_VERSION
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'

describe('daemon command arguments', () => {
  const baseOptions = {
    entryPath: '/app/out/main/daemon-entry.js',
    userDataPath: '/tmp/orca-user-data',
    socketPath: '/tmp/orca-runtime/.ho-1234abcd.sock',
    tokenPath: '/tmp/orca-runtime/.ho-1234abcd.tok',
    pidPath: '/tmp/orca-runtime/.ho-1234abcd.pid',
    launchNonce: 'nonce-handover-1',
    macosLoginSessionWatch: false
  }

  it('round-trips staged handover launch arguments through buildDaemonScriptArgs and parseArgs', () => {
    const argv = buildDaemonScriptArgs(baseOptions, '/app/orca')
    const parsed = parseArgs(argv)

    expect(parsed.socketPath).toBe(baseOptions.socketPath)
    expect(parsed.tokenPath).toBe(baseOptions.tokenPath)
    expect(parsed.pidPath).toBe(baseOptions.pidPath)
    expect(parsed.launchNonce).toBe(baseOptions.launchNonce)
    expect(parsed.entryPath).toBe(baseOptions.entryPath)
    expect(parsed.spawnerExecPath).toBe('/app/orca')
  })

  it('rejects empty pidPath or launchNonce in buildDaemonScriptArgs', () => {
    expect(() => buildDaemonScriptArgs({ ...baseOptions, pidPath: '' }, '/app/orca')).toThrow(
      /pidPath/
    )
    expect(() => buildDaemonScriptArgs({ ...baseOptions, pidPath: '   ' }, '/app/orca')).toThrow(
      /pidPath/
    )
    expect(() => buildDaemonScriptArgs({ ...baseOptions, launchNonce: '' }, '/app/orca')).toThrow(
      /launchNonce/
    )
    expect(() =>
      buildDaemonScriptArgs({ ...baseOptions, launchNonce: '   ' }, '/app/orca')
    ).toThrow(/launchNonce/)
  })

  it('fails naming the paired flag when its value is empty or missing', () => {
    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record',
        '',
        '--launch-nonce',
        baseOptions.launchNonce
      ])
    ).toThrow(/--pid-record/)

    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record',
        baseOptions.pidPath,
        '--launch-nonce',
        ''
      ])
    ).toThrow(/--launch-nonce/)

    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record'
      ])
    ).toThrow(/--pid-record/)
  })

  it('keeps the pid-record and launch-nonce pair rule strict', () => {
    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record',
        baseOptions.pidPath
      ])
    ).toThrow(/together/)

    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--launch-nonce',
        baseOptions.launchNonce
      ])
    ).toThrow(/together/)
  })

  it('derives the Linux handover gate from host and daemon cgroups for both cross-protocol and same-protocol', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-handover-gate-'))
    try {
      const runtimeDir = join(dir, 'runtime')
      const procRoot = join(dir, 'proc')
      const daemonPidPath = join(runtimeDir, 'daemon.pid')
      mkdirSync(runtimeDir, { recursive: true })
      mkdirSync(join(procRoot, '4242'), { recursive: true })
      mkdirSync(join(procRoot, '4141'), { recursive: true })

      // Missing host pid record -> declined for both same-protocol and cross-protocol.
      expect(
        await liveHandoverDeclineReason('same-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toMatch(/process record/)
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toMatch(/process record/)

      writeFileSync(join(runtimeDir, 'pty-host-v1.pid'), JSON.stringify({ pid: 4242 }))
      // Missing /proc/<pid>/cgroup -> declined.
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toMatch(/scope/)

      // Host in orca-daemon-* scope (v1.4.292-299 or fallback) -> declined.
      writeFileSync(
        join(procRoot, '4242', 'cgroup'),
        '0::/user.slice/user-1000.slice/user@1000.service/orca-daemon-old.scope\n'
      )
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toMatch(/daemon scope/)

      // Host in its own orca-terminal-host-* scope -> allowed for both same-protocol and cross-protocol.
      writeFileSync(
        join(procRoot, '4242', 'cgroup'),
        '0::/user.slice/user-1000.slice/user@1000.service/orca-terminal-host-abc.scope\n'
      )
      expect(
        await liveHandoverDeclineReason('same-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toBeNull()
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toBeNull()

      // Unscoped host adopted by a scoped daemon (orca-daemon-*) -> declined (F2).
      writeFileSync(join(procRoot, '4242', 'cgroup'), '0::/user.slice/session-1.scope\n')
      writeFileSync(daemonPidPath, JSON.stringify({ pid: 4141 }))
      writeFileSync(
        join(procRoot, '4141', 'cgroup'),
        '0::/user.slice/user-1000.slice/user@1000.service/orca-daemon-new.scope\n'
      )
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toMatch(/daemon-bound terminal slice/)

      // Unscoped host with unreadable daemon scope -> declined (F2).
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          procRoot
        })
      ).toMatch(/daemon scope/)

      // Genuinely unscoped host and daemon (no user manager) -> allowed.
      writeFileSync(join(procRoot, '4141', 'cgroup'), '0::/user.slice/session-1.scope\n')
      expect(
        await liveHandoverDeclineReason('cross-protocol', {
          platform: 'linux',
          runtimeDir,
          daemonPidPath,
          procRoot
        })
      ).toBeNull()

      expect(await liveHandoverDeclineReason('same-protocol', { platform: 'win32' })).toBeNull()
      expect(await liveHandoverDeclineReason('cross-protocol', { platform: 'win32' })).toBeNull()
      expect(await liveHandoverDeclineReason('same-protocol', { platform: 'darwin' })).toBeNull()
      expect(await liveHandoverDeclineReason('cross-protocol', { platform: 'darwin' })).toBeNull()

      // An uncommitted orcad update candidate must never migrate or retire the incumbent daemon.
      takeOrcadSupervisorChannel({
        env: {
          [ORCA_SERVE_SUPERVISOR_IPC_ENV]: ORCAD_SUPERVISOR_IPC_VERSION,
          [ORCA_SERVE_CANDIDATE_TXN_ENV]: 'txn-uncommitted'
        },
        connected: true,
        send: () => true,
        on: () => {},
        off: () => {}
      })
      try {
        expect(
          await liveHandoverDeclineReason('same-protocol', {
            platform: 'linux',
            runtimeDir,
            daemonPidPath,
            procRoot
          })
        ).toMatch(/not committed/)
        expect(
          await liveHandoverDeclineReason('cross-protocol', {
            platform: 'linux',
            runtimeDir,
            daemonPidPath,
            procRoot
          })
        ).toMatch(/not committed/)
      } finally {
        takeOrcadSupervisorChannel({ env: {}, on: () => {}, off: () => {} })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves running automatic-work marker across rebind, counts adopted sessions in growth and gate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-handover-invariants-'))
    try {
      const boot = { bootTimeMs: 1_000, bootId: 'boot-1' }
      const canonical = join(dir, 'daemon.automatic-work-run.json')
      const staging = join(dir, '.ho-1.automatic-work-run.json')
      const noopLog = { log: () => {} }
      const incumbent = new AutomaticWorkRunMarker(canonical, noopLog)
      incumbent.open(2_000, boot)
      incumbent.arm()
      const successor = new AutomaticWorkRunMarker(staging, noopLog)
      successor.open(2_100, boot)
      await successor.rebind(canonical)
      expect(JSON.parse(readFileSync(canonical, 'utf8')).state).toBe('running')

      let armed = 0
      const gate = new TerminalSpawnGate({
        log: () => {},
        mode: 'enforce',
        armAutomaticWork: () => {
          armed += 1
        }
      })
      gate.adoptLiveSessions([
        { sessionId: 'sess-adopted-1', automatic: true },
        { sessionId: 'sess-adopted-2', automatic: false }
      ])
      expect(gate.snapshot()).toMatchObject({ terminals: 2, liveAutomatic: 1 })
      expect(gate.isLiveAutomatic('sess-adopted-1')).toBe(true)
      expect(armed).toBe(1)
      gate.onSessionExit('sess-adopted-1')
      gate.onSessionExit('sess-adopted-2')
      expect(gate.snapshot()).toMatchObject({ terminals: 0, liveAutomatic: 0 })

      let step = 0
      const trips: unknown[] = []
      const monitor = new DaemonProcessGrowthMonitor({
        rootPid: 10,
        listSessions: () => [
          { sessionId: 'a', pid: 30 },
          { sessionId: 'b', pid: 40 }
        ],
        recentAutomaticWork: () => true,
        sampleWhenIdle: true,
        onLevelChanged: () => {},
        onTrip: (t) => trips.push(...t),
        now: () => step * 5_000,
        readRows: async () => [
          { pid: 10, ppid: 1 },
          { pid: 20, ppid: 1 },
          { pid: 30, ppid: 20 },
          { pid: 40, ppid: 20 },
          ...Array.from({ length: step * 150 }, (_, i) => ({ pid: 100 + i, ppid: 30 })),
          ...Array.from({ length: step * 150 }, (_, i) => ({ pid: 10_000 + i, ppid: 40 }))
        ]
      })
      for (step = 0; step < 4; step++) {
        await monitor.sample()
      }
      expect(monitor.level).toBe('critical')
      expect(trips.length).toBeGreaterThan(0)
      monitor.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
