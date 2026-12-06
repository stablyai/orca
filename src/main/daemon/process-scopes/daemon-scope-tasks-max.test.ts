import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildDurableDaemonScopeCommand,
  buildLegacyScopeMigrationCommand,
  SYSTEMD_TASKS_MAX_INFINITY
} from './daemon-cgroup-scope'
import {
  buildDaemonScopeTasksMaxRelaxCommand,
  readCappedDurableDaemonScopeUnit,
  recheckHealthAfterTasksMaxRelax,
  relaxAdoptedDaemonScopeTasksMax,
  type AsyncScopeCommandRunner
} from './daemon-scope-tasks-max'

const tempDirs: string[] = []
const openServers: ReturnType<typeof createServer>[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createBusSocketDir(): Promise<string> {
  const dir = makeTempDir('orca-bus-dir-')
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(join(dir, 'bus'), () => resolve())
  })
  openServers.push(server)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(
    openServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
  )
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Linux durable daemon scope TasksMax invariants', () => {
  it('lifts DefaultTasksMax on durable daemon launches and legacy scope migrations', () => {
    const launch = buildDurableDaemonScopeCommand(
      '/usr/bin/node',
      ['daemon-entry.js'],
      'nonce-1',
      { XDG_RUNTIME_DIR: '/run/user/1000' },
      null
    )
    expect(launch.command).toBe('systemd-run')
    expect(launch.args).toContain('--property=TasksMax=infinity')

    const migrate = buildLegacyScopeMigrationCommand(
      'nonce-1',
      [1234],
      { XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'disabled:' },
      null
    )
    expect(migrate.command).toBe('busctl')
    expect(migrate.env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined()
    expect(migrate.args).toEqual([
      '--user',
      'call',
      'org.freedesktop.systemd1',
      '/org/freedesktop/systemd1',
      'org.freedesktop.systemd1.Manager',
      'StartTransientUnit',
      'ssa(sv)a(sa(sv))',
      'orca-daemon-nonce-1.scope',
      'fail',
      '2',
      'PIDs',
      'au',
      '1',
      '1234',
      'TasksMax',
      't',
      SYSTEMD_TASKS_MAX_INFINITY,
      '0'
    ])
  })

  it('detects capped adopted orca-daemon scopes on cgroup v2, v1, and hybrid layouts', async () => {
    const root = makeTempDir('orca-cgroup-parse-')
    const procRoot = join(root, 'proc')
    const cgroupRoot = join(root, 'cgroup')
    const v2ScopeRel = 'user.slice/user-1000.slice/user@1000.service/app.slice/orca-daemon-v2.scope'
    const v1ScopeRel = 'user.slice/user-1000.slice/user@1000.service/app.slice/orca-daemon-v1.scope'
    const hybridRel =
      'user.slice/user-1000.slice/user@1000.service/app.slice/orca-daemon-hybrid.scope'
    const legacyRel = 'user.slice/user-1000.slice/user@1000.service/app.slice/app-orca-123.scope'

    mkdirSync(join(procRoot, '4242'), { recursive: true })
    writeFileSync(join(procRoot, '4242', 'cgroup'), `0::/${v2ScopeRel}\n`)
    mkdirSync(join(cgroupRoot, v2ScopeRel), { recursive: true })
    writeFileSync(join(cgroupRoot, v2ScopeRel, 'pids.max'), '977\n')

    mkdirSync(join(procRoot, '4243'), { recursive: true })
    writeFileSync(
      join(procRoot, '4243', 'cgroup'),
      `2:pids:/${v1ScopeRel}\n1:name=systemd:/${v1ScopeRel}\n`
    )
    mkdirSync(join(cgroupRoot, 'pids', v1ScopeRel), { recursive: true })
    writeFileSync(join(cgroupRoot, 'pids', v1ScopeRel, 'pids.max'), '977\n')

    // Hybrid host: v2 unified entry lacks pids.max; v1 pids controller enforces 977.
    mkdirSync(join(procRoot, '4244'), { recursive: true })
    writeFileSync(
      join(procRoot, '4244', 'cgroup'),
      `0::/${hybridRel}\n2:pids:/${hybridRel}\n1:name=systemd:/${hybridRel}\n`
    )
    mkdirSync(join(cgroupRoot, hybridRel), { recursive: true })
    mkdirSync(join(cgroupRoot, 'pids', hybridRel), { recursive: true })
    writeFileSync(join(cgroupRoot, 'pids', hybridRel, 'pids.max'), '977\n')

    mkdirSync(join(procRoot, '4343'), { recursive: true })
    writeFileSync(join(procRoot, '4343', 'cgroup'), `0::/${legacyRel}\n`)
    mkdirSync(join(cgroupRoot, legacyRel), { recursive: true })
    writeFileSync(join(cgroupRoot, legacyRel, 'pids.max'), '977\n')

    await expect(readCappedDurableDaemonScopeUnit(4242, procRoot, cgroupRoot)).resolves.toBe(
      'orca-daemon-v2.scope'
    )
    await expect(readCappedDurableDaemonScopeUnit(4243, procRoot, cgroupRoot)).resolves.toBe(
      'orca-daemon-v1.scope'
    )
    await expect(readCappedDurableDaemonScopeUnit(4244, procRoot, cgroupRoot)).resolves.toBe(
      'orca-daemon-hybrid.scope'
    )
    await expect(readCappedDurableDaemonScopeUnit(4343, procRoot, cgroupRoot)).resolves.toBeNull()

    writeFileSync(join(cgroupRoot, v2ScopeRel, 'pids.max'), 'max\n')
    writeFileSync(join(cgroupRoot, 'pids', v1ScopeRel, 'pids.max'), 'max\n')
    writeFileSync(join(cgroupRoot, 'pids', hybridRel, 'pids.max'), 'max\n')
    await expect(readCappedDurableDaemonScopeUnit(4242, procRoot, cgroupRoot)).resolves.toBeNull()
    await expect(readCappedDurableDaemonScopeUnit(4243, procRoot, cgroupRoot)).resolves.toBeNull()
    await expect(readCappedDurableDaemonScopeUnit(4244, procRoot, cgroupRoot)).resolves.toBeNull()
  })

  it.skipIf(process.platform === 'win32')(
    'lifts TasksMax=infinity live asynchronously via busctl with clamped recovery timeout',
    async () => {
      const root = makeTempDir('orca-cgroup-live-')
      const procRoot = join(root, 'proc')
      const cgroupRoot = join(root, 'cgroup')
      const scopeRel =
        'user.slice/user-1000.slice/user@1000.service/app.slice/orca-daemon-abc.scope'

      mkdirSync(join(procRoot, '4242'), { recursive: true })
      writeFileSync(join(procRoot, '4242', 'cgroup'), `0::/${scopeRel}\n`)
      mkdirSync(join(cgroupRoot, scopeRel), { recursive: true })
      writeFileSync(join(cgroupRoot, scopeRel, 'pids.max'), '977\n')

      const busDir = await createBusSocketDir()
      const bootDir = makeTempDir('orca-systemd-boot-')
      const runRelax = vi.fn<AsyncScopeCommandRunner>(async () => ({ code: 0, timedOut: false }))

      vi.useFakeTimers()
      vi.setSystemTime(1_000_000)

      await expect(
        relaxAdoptedDaemonScopeTasksMax(4242, {
          platform: 'linux',
          env: { DBUS_SESSION_BUS_ADDRESS: 'disabled:' },
          canonicalRuntimeDir: busDir,
          systemdBootPath: bootDir,
          deadlineMs: 1_001_250,
          readCappedScope: (pid) => readCappedDurableDaemonScopeUnit(pid, procRoot, cgroupRoot),
          runRelax
        })
      ).resolves.toBe(true)

      expect(runRelax).toHaveBeenCalledTimes(1)
      const [command, passedTimeoutMs] = runRelax.mock.calls[0] ?? []
      expect(passedTimeoutMs).toBe(1_250)
      expect(command).toEqual(
        buildDaemonScopeTasksMaxRelaxCommand(
          'orca-daemon-abc.scope',
          { DBUS_SESSION_BUS_ADDRESS: 'disabled:' },
          busDir
        )
      )
      expect(command?.env.XDG_RUNTIME_DIR).toBe(busDir)
      expect(command?.env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined()
      expect(command?.args).toEqual([
        '--user',
        'call',
        'org.freedesktop.systemd1',
        '/org/freedesktop/systemd1',
        'org.freedesktop.systemd1.Manager',
        'SetUnitProperties',
        'sba(sv)',
        'orca-daemon-abc.scope',
        'true',
        '1',
        'TasksMax',
        't',
        SYSTEMD_TASKS_MAX_INFINITY
      ])

      // Once relaxed to `max`, adoption performs zero subprocess calls.
      writeFileSync(join(cgroupRoot, scopeRel, 'pids.max'), 'max\n')
      await expect(
        relaxAdoptedDaemonScopeTasksMax(4242, {
          platform: 'linux',
          env: {},
          canonicalRuntimeDir: busDir,
          systemdBootPath: bootDir,
          deadlineMs: 1_005_000,
          readCappedScope: (pid) => readCappedDurableDaemonScopeUnit(pid, procRoot, cgroupRoot),
          runRelax
        })
      ).resolves.toBe(false)
      expect(runRelax).toHaveBeenCalledTimes(1)

      // Exhausted recovery budget (including hung/slow async preparation) or non-Linux hosts never overrun or invoke busctl.
      const hungPrep = relaxAdoptedDaemonScopeTasksMax(4242, {
        platform: 'linux',
        env: {},
        canonicalRuntimeDir: busDir,
        systemdBootPath: bootDir,
        deadlineMs: 1_000_020,
        readCappedScope: () => new Promise<string | null>(() => {}),
        runRelax
      })
      await vi.advanceTimersByTimeAsync(20)
      await expect(hungPrep).resolves.toBe(false)
      await expect(
        relaxAdoptedDaemonScopeTasksMax(4242, {
          platform: 'darwin',
          env: {},
          canonicalRuntimeDir: busDir,
          systemdBootPath: bootDir,
          deadlineMs: 1_005_000,
          readCappedScope: async () => 'orca-daemon-abc.scope',
          runRelax
        })
      ).resolves.toBe(false)
      expect(runRelax).toHaveBeenCalledTimes(1)
    }
  )

  it('preserves pty-spawn-unhealthy unless post-relaxation health recheck returns healthy', async () => {
    const recheck = vi.fn<() => Promise<'healthy' | 'unhealthy' | 'pty-spawn-unhealthy'>>()
    recheck.mockResolvedValueOnce('unhealthy')
    await expect(
      recheckHealthAfterTasksMaxRelax('pty-spawn-unhealthy', async () => true, recheck)
    ).resolves.toBe('pty-spawn-unhealthy')

    recheck.mockResolvedValueOnce('healthy')
    await expect(
      recheckHealthAfterTasksMaxRelax('pty-spawn-unhealthy', async () => true, recheck)
    ).resolves.toBe('healthy')

    await expect(
      recheckHealthAfterTasksMaxRelax('pty-spawn-unhealthy', async () => false, recheck)
    ).resolves.toBe('pty-spawn-unhealthy')
    expect(recheck).toHaveBeenCalledTimes(2)
  })
})
