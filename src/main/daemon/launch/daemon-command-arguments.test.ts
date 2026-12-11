import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AutomaticWorkRunMarker } from '../admission/automatic-work-run-marker-store'
import { DaemonProcessGrowthMonitor } from '../admission/daemon-process-growth-monitor'
import { TerminalSpawnGate } from '../admission/terminal-spawn-gate'
import { parseArgs } from './daemon-command-arguments'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import { liveHandoverDeclineReason } from './daemon-live-handover'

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

  it('declines live handover on Linux and Windows and keeps macOS cross-protocol enabled', () => {
    expect(liveHandoverDeclineReason('same-protocol', 'linux')).toMatch(/Linux/)
    expect(liveHandoverDeclineReason('cross-protocol', 'linux')).toMatch(/Linux/)
    expect(liveHandoverDeclineReason('same-protocol', 'win32')).toMatch(/Windows/)
    expect(liveHandoverDeclineReason('cross-protocol', 'win32')).toMatch(/Windows/)
    expect(liveHandoverDeclineReason('same-protocol', 'darwin')).toMatch(/same-protocol/)
    expect(liveHandoverDeclineReason('cross-protocol', 'darwin')).toBeNull()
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
