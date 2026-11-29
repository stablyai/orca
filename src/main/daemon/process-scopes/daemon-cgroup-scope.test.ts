import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  daemonScopeUnitName,
  detectOwnCgroupScopeUnit,
  isDaemonScopeUnit,
  isLegacyDaemonScopeUnit,
  ownFreshDaemonScope
} from './daemon-cgroup-scope'
import {
  migrateVerifiedLegacyDaemonScope,
  readDaemonProcessTreePids,
  readLegacyDaemonScopeProcesses
} from './daemon-legacy-scope-migration'

const servers: Server[] = []
const directories: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  directories.push(dir)
  return dir
}

function runtimeDirWithBus(): string {
  const dir = tempDir('kairo-scope-bus-')
  const server = createServer()
  server.listen(join(dir, 'bus'))
  servers.push(server)
  return dir
}

function writeProcTree(root: string, rows: [pid: number, ppid: number][]): void {
  for (const [pid, ppid] of rows) {
    const dir = join(root, String(pid))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'stat'), `${pid} (kairod) S ${ppid} ${pid} ${pid} 0 -1 0\n`)
  }
}

function writeCgroup(procRoot: string, pid: number, path: string): void {
  const dir = join(procRoot, String(pid))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'cgroup'), `0::${path}\n`)
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon scope namespace', () => {
  it('names new daemons in the Kairo-owned namespace', () => {
    expect(daemonScopeUnitName('abc-123')).toBe('kairo-daemon-abc-123.scope')
    expect(daemonScopeUnitName('bad/name with spaces')).toBe(
      'kairo-daemon-bad-name-with-spaces.scope'
    )
  })

  it('never treats a current Orca daemon scope as a legacy scope to claim', () => {
    expect(isLegacyDaemonScopeUnit('app-orca-1.scope')).toBe(true)
    expect(isLegacyDaemonScopeUnit('orca-daemon-abc.scope')).toBe(false)
    expect(isLegacyDaemonScopeUnit('kairo-daemon-abc.scope')).toBe(false)
  })

  it('reports executors in Kairo, historical Kairo, and upstream legacy scopes', () => {
    expect(isDaemonScopeUnit('kairo-daemon-abc.scope')).toBe(true)
    expect(isDaemonScopeUnit('orca-daemon-abc.scope')).toBe(true)
    expect(isDaemonScopeUnit('app-orca-1.scope')).toBe(true)
    expect(isDaemonScopeUnit('other.scope')).toBe(false)
  })

  it('reads its own cgroup unit for every historical name', () => {
    for (const unit of ['kairo-daemon-abc.scope', 'orca-daemon-abc.scope', 'app-orca-1.scope']) {
      const cgroup = join(tempDir('kairo-cgroup-'), 'self.cgroup')
      writeFileSync(cgroup, `0::/user.slice/user-1000.slice/user@1000.service/${unit}\n`)
      expect(detectOwnCgroupScopeUnit('linux', cgroup)).toBe(unit)
    }
  })

  it('claims a fresh scope only when the launcher named it exactly', () => {
    const detect = () => 'kairo-daemon-nonce.scope'
    expect(ownFreshDaemonScope(true, 'nonce', detect)).toBe('kairo-daemon-nonce.scope')
    expect(ownFreshDaemonScope(true, 'other', detect)).toBeNull()
    expect(ownFreshDaemonScope(false, 'nonce', detect)).toBeNull()
  })
})

describe('legacy scope ownership evidence', () => {
  it('moves only the verified daemon and its descendants out of a shared legacy scope', async () => {
    const procRoot = tempDir('kairo-proc-')
    const cgroupRoot = tempDir('kairo-cgroups-')
    writeProcTree(procRoot, [
      [10, 1],
      [11, 10],
      [12, 11],
      [99, 1]
    ])
    const unit = 'app-orca-1.scope'
    const scopePath = `user.slice/user-1000.slice/user@1000.service/app.slice/${unit}`
    writeCgroup(procRoot, 10, `/${scopePath}`)
    mkdirSync(join(cgroupRoot, scopePath), { recursive: true })
    writeFileSync(join(cgroupRoot, scopePath, 'cgroup.procs'), '10\n11\n12\n99\n')

    await expect(readLegacyDaemonScopeProcesses(10, procRoot, cgroupRoot)).resolves.toEqual({
      unit,
      pids: [10, 11, 12]
    })
  })

  it('refuses to claim an independently owned orca-daemon scope', async () => {
    const procRoot = tempDir('kairo-proc-')
    const cgroupRoot = tempDir('kairo-cgroups-')
    writeProcTree(procRoot, [[20, 1]])
    const scopePath = 'user.slice/user-1000.slice/user@1000.service/orca-daemon-foreign.scope'
    writeCgroup(procRoot, 20, `/${scopePath}`)
    mkdirSync(join(cgroupRoot, scopePath), { recursive: true })
    writeFileSync(join(cgroupRoot, scopePath, 'cgroup.procs'), '20\n')

    await expect(readLegacyDaemonScopeProcesses(20, procRoot, cgroupRoot)).resolves.toBeNull()
  })

  it('collects the process tree without unrelated PIDs', async () => {
    const procRoot = tempDir('kairo-proc-')
    writeProcTree(procRoot, [
      [30, 1],
      [31, 30],
      [32, 31],
      [40, 1]
    ])
    await expect(readDaemonProcessTreePids(30, procRoot)).resolves.toEqual([30, 31, 32])
  })
})

describe('legacy scope migration', () => {
  it('migrates only the verified process tree into a Kairo scope', async () => {
    const runtimeDir = runtimeDirWithBus()
    const migratedCommands: { command: string; args: string[] }[] = []
    const runMigration = vi.fn(async (command: { command: string; args: string[] }) => {
      migratedCommands.push(command)
      return { code: 0, timedOut: false }
    })

    await expect(
      migrateVerifiedLegacyDaemonScope(10, 'new-nonce', {
        env: { XDG_RUNTIME_DIR: runtimeDir },
        platform: 'linux',
        canonicalRuntimeDir: runtimeDir,
        readProcesses: async () => ({ unit: 'app-orca-1.scope', pids: [10, 11] }),
        systemdBootPath: tempDir('kairo-systemd-'),
        runVersionProbe: () => ({ code: 0, timedOut: false }),
        runMigration,
        outlivesCaller: () => true
      })
    ).resolves.toBe(true)

    expect(migratedCommands[0]?.command).toBe('busctl')
    expect(migratedCommands[0]?.args).toContain('kairo-daemon-new-nonce.scope')
    expect(migratedCommands[0]?.args).toContain('2')
    expect(migratedCommands[0]?.args.slice(-3, -1)).toEqual(['10', '11'])
  })

  it('never migrates into a user manager that dies at logout', async () => {
    const runtimeDir = runtimeDirWithBus()
    const runMigration = vi.fn(async () => ({ code: 0, timedOut: false }))
    await expect(
      migrateVerifiedLegacyDaemonScope(10, 'new-nonce', {
        env: { XDG_RUNTIME_DIR: runtimeDir },
        platform: 'linux',
        canonicalRuntimeDir: runtimeDir,
        readProcesses: async () => ({ unit: 'app-orca-1.scope', pids: [10] }),
        systemdBootPath: tempDir('kairo-systemd-'),
        runVersionProbe: () => ({ code: 0, timedOut: false }),
        runMigration,
        outlivesCaller: () => false
      })
    ).resolves.toBe(false)
    expect(runMigration).not.toHaveBeenCalled()
  })

  it('skips the blocking scope probes when the daemon is not in a legacy scope', async () => {
    const runVersionProbe = vi.fn(() => ({ code: 0, timedOut: false }))
    await expect(
      migrateVerifiedLegacyDaemonScope(10, 'new-nonce', {
        env: { XDG_RUNTIME_DIR: runtimeDirWithBus() },
        platform: 'linux',
        readProcesses: async () => null,
        systemdBootPath: tempDir('kairo-systemd-'),
        runVersionProbe,
        outlivesCaller: () => true
      })
    ).resolves.toBe(false)
    expect(runVersionProbe).not.toHaveBeenCalled()
  })
})
