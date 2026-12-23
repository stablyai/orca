// Execute generated commands in /bin/sh to catch quoting and shell-semantic errors.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  exportProfileStateJson,
  importProfileStateJson
} from '../../persistence/profile-state/documents/profile-state-documents'
import { openProfileStateDatabase } from '../../persistence/profile-state/database/profile-state-database'
import { orcadLivenessProbeCommand, parseOrcadLiveness } from './orcad-remote-launch'
import {
  ORCAD_LAUNCH_MACHINE_COMMAND,
  ORCAD_PID_FILENAME,
  ORCAD_PID_MACHINE_FILENAME,
  ORCAD_READINESS_FILENAME
} from './orcad-remote-host-support'
import { ORCAD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  listRemoteInstallBaseDirsCommand,
  MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES
} from './remote-install-gc-listing-command'
import { ORCAD_INSTALL_MODEL } from './remote-install-model'
import { posixCurrentBootIdentityAssignment } from './remote-install-lock-boot-identity'
import { ORCAD_MACHINE_BOOT_COMMAND } from '../lifecycle/orcad-managed-crash-loop'
import { remoteOrcadBuildHashCommand } from './orcad-remote-build-hash'
import { ORCAD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_BUILD_HASH_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-build-identity'
import {
  orcadLaunchExitedDuringWait,
  orcadReadinessWaitCommand
} from './orcad-remote-readiness-wait'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import {
  orcadSnapshotSpaceCommand,
  parseOrcadSnapshotSpace
} from '../host-state/orcad-state-snapshot-space'
import { parseOrcadStopOutcome, stopOrcadCommand } from './orcad-remote-process-control'
import {
  captureOrcadStateSnapshotCommand,
  compareOrcadStateSnapshotCommand,
  orcadSnapshotIsUnchanged,
  parseOrcadSnapshotCapture,
  parseOrcadSnapshotRestore,
  restoreOrcadStateSnapshotCommand
} from '../host-state/orcad-state-snapshot'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  ORCAD_BUILD_HASH_MARKER,
  ORCAD_WINDOWS_HOST_SCRIPT
} from '../host-state/orcad-windows-host-script'

const host = getRemoteHostPlatform('linux-x64')
let root = ''
let dataDir = ''
let snapshotDir = ''
const baseDir = (): string => join(root, '.orca-remote')
let versionDir = ''
const launchedPids = new Set<number>()
// Every case runs the Linux-host commands through /bin/sh, which Windows does not have.
const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

/** Stock Fedora WSL ships neither (#65477); both fail as a missing command would. */
const WITHOUT_AWK_OR_PS = 'awk() { return 127; }; ps() { return 127; };'

function sh(command: string): string {
  return execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orcad-shell-'))
  dataDir = join(root, '.orca')
  snapshotDir = join(root, 'snapshots', 'pre-0.2.0+bb01-1000')
  versionDir = join(root, '.orca-remote', 'orcad-0.2.0+bb01')
  mkdirSync(join(dataDir, 'profiles', 'p1'), { recursive: true })
  mkdirSync(join(dataDir, 'daemon'), { recursive: true })
  mkdirSync(versionDir, { recursive: true })
  writeFileSync(join(dataDir, 'orca-profile-index.json'), '{"v":"before"}')
  writeFileSync(join(dataDir, 'profiles', 'p1', 'orca-data.json'), '{"repos":"before"}')
  writeFileSync(join(dataDir, 'daemon', 'daemon.sock.token'), 'live-daemon-token')
})

afterEach(() => {
  for (const pid of launchedPids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  launchedPids.clear()
  rmSync(root, { recursive: true, force: true })
})

it.each(process.platform === 'win32' ? ['Windows'] : ['POSIX', 'Windows'])(
  '%s recovery ignores new backups while guarding live profile state',
  (platform) => {
    const windows = platform === 'Windows'
    const script = join(baseDir(), 'host-state.cjs')
    if (windows) {
      writeFileSync(script, ORCAD_WINDOWS_HOST_SCRIPT)
    }
    const run = (op: string): string =>
      execFileSync(process.execPath, [script, op, dataDir, snapshotDir], { encoding: 'utf8' })
    // Every POSIX answer must be the same on a distro without awk (#65477).
    const compare = (): boolean => {
      if (windows) {
        return orcadSnapshotIsUnchanged(run('snapshot-compare'))
      }
      const command = compareOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir())
      const [withAwk, withoutAwk] = ['', WITHOUT_AWK_OR_PS].map((shadow) =>
        orcadSnapshotIsUnchanged(sh(`${shadow} ${command}`))
      )
      expect(withoutAwk).toBe(withAwk)
      return withAwk === true
    }

    const profileDir = join(dataDir, 'profiles', 'p1')
    const primary = join(profileDir, 'profile-state.db')
    const previousBackup = join(
      profileDir,
      'profile-state.db.backup.1-12345678-abcd-4123-8123-123456789abc.db'
    )
    const newBackup = 'profile-state.db.backup.2-12345678-abcd-4123-8123-123456789abc.db'
    const nested = join(profileDir, 'nested')
    mkdirSync(nested)
    writeFileSync(primary, 'before')
    writeFileSync(previousBackup, 'old backup')
    const captured = windows
      ? run('snapshot-capture')
      : sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    expect(parseOrcadSnapshotCapture(captured)).toBe('captured')

    writeFileSync(join(profileDir, newBackup), 'new backup')
    expect(compare()).toBe(true)
    rmSync(previousBackup)
    expect(compare()).toBe(false)
    writeFileSync(previousBackup, 'altered backup')
    expect(compare()).toBe(false)
    writeFileSync(previousBackup, 'old backup')
    const malformedBackup = join(profileDir, 'profile-state.db.backup.invalid.db')
    writeFileSync(malformedBackup, 'invalid backup')
    expect(compare()).toBe(false)
    rmSync(malformedBackup)
    rmSync(join(profileDir, newBackup))
    mkdirSync(join(profileDir, newBackup))
    expect(compare()).toBe(false)
    rmSync(join(profileDir, newBackup), { recursive: true })
    writeFileSync(primary, 'after')
    expect(compare()).toBe(false)
    writeFileSync(primary, 'before')
    writeFileSync(join(profileDir, 'orca-data.json'), 'changed legacy state')
    expect(compare()).toBe(false)
    writeFileSync(join(profileDir, 'orca-data.json'), '{"repos":"before"}')
    writeFileSync(join(nested, newBackup), 'real nested data')
    expect(compare()).toBe(false)
  }
)

describeOnPosix('state snapshot commands, run for real', () => {
  it('does not accept ambiguous diff paths as generated backups', () => {
    const profiles = join(dataDir, 'profiles')
    const alias = join(profiles, 'p1: extra')
    mkdirSync(alias)
    const backup = 'profile-state.db.backup.1-12345678-abcd-4123-8123-123456789abc.db'
    expect(
      parseOrcadSnapshotCapture(
        sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe('captured')
    writeFileSync(join(alias, backup), 'backup')
    writeFileSync(join(profiles, 'p1', `extra: ${backup}`), 'real state')
    const compare = compareOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir())
    expect(sh(compare).trim()).toBe('CHANGED')
    rmSync(join(alias, backup))
    rmSync(join(profiles, 'p1', `extra: ${backup}`))
    writeFileSync(join(profiles, 'p1', backup), 'backup')
    writeFileSync(join(profiles, 'p1', `${backup}\n`), 'real state')
    expect(sh(compare).trim()).toBe('CHANGED')
  })

  it.each([
    { profiles: 1, files: 300, addBackup: true, commands: ['find', 'diff'] },
    { profiles: 100, files: 1, addBackup: false, commands: ['find', 'diff'] }
  ])(
    'uses one profiles diff for $profiles profile(s) with $files unchanged file(s) each',
    ({ profiles, files, addBackup, commands }) => {
      rmSync(join(dataDir, 'orca-profile-index.json'))
      const backup = 'profile-state.db.backup.1-12345678-abcd-4123-8123-123456789abc.db'
      for (let profileIndex = 0; profileIndex < profiles; profileIndex++) {
        const profile = join(dataDir, 'profiles', `test-${profileIndex}`)
        mkdirSync(profile)
        writeFileSync(join(profile, backup), 'existing backup')
        for (let index = 0; index < files; index++) {
          writeFileSync(join(profile, `witness-${index}.txt`), 'retained content\n')
        }
      }
      expect(
        parseOrcadSnapshotCapture(
          sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
        )
      ).toBe('captured')
      if (addBackup) {
        writeFileSync(join(dataDir, 'profiles', 'p1', backup), 'new backup')
      }
      const log = join(root, 'comparison-commands')
      const compare = compareOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir())
      const instrument = `log=$1;
      diff() { printf 'diff\\n' >> "$log"; command diff "$@"; }
      awk() { printf 'awk\\n' >> "$log"; command awk "$@"; }
      grep() { printf 'grep\\n' >> "$log"; command grep "$@"; }
      find() { printf 'find\\n' >> "$log"; command find "$@"; }
      ${compare}`
      expect(
        execFileSync('/bin/sh', ['-c', instrument, 'compare', log], { encoding: 'utf8' }).trim()
      ).toBe('UNCHANGED')
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
        'find',
        ...commands,
        ...(addBackup ? ['find'] : [])
      ])
    }
  )

  it('requires an intact comparison snapshot before an older build can restart', () => {
    expect(
      orcadSnapshotIsUnchanged(
        sh(compareOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe(false)
    sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    writeFileSync(join(snapshotDir, 'state.tar'), 'not an archive')
    expect(
      orcadSnapshotIsUnchanged(
        sh(compareOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe(false)
    expect(readFileSync(join(dataDir, 'profiles', 'p1', 'orca-data.json'), 'utf8')).toBe(
      '{"repos":"before"}'
    )
  })

  it('rejects symlinked profile state that a tar snapshot does not preserve', () => {
    const external = join(root, 'external-profile')
    mkdirSync(external)
    writeFileSync(join(external, 'orca-data.json'), '{"before":true}')
    const profile = join(dataDir, 'profiles', 'linked')
    symlinkSync(external, profile)

    expect(
      parseOrcadSnapshotCapture(
        sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe('failed')

    mkdirSync(snapshotDir, { recursive: true })
    execFileSync('tar', ['-C', dataDir, '-cf', join(snapshotDir, 'state.tar'), 'profiles'])
    writeFileSync(join(external, 'orca-data.json'), '{"candidate":true}')
    expect(
      orcadSnapshotIsUnchanged(
        sh(compareOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe(false)
    expect(readFileSync(join(external, 'orca-data.json'), 'utf8')).toBe('{"candidate":true}')
  })

  it('round-trips a quiescent SQLite profile database with its WAL sidecars', () => {
    const profileDirectory = join(dataDir, 'profiles', 'p1')
    const databasePath = join(profileDirectory, 'profile-state.db')
    const opened = openProfileStateDatabase(databasePath, 'p1')
    try {
      importProfileStateJson(
        opened.db,
        JSON.stringify({ settings: { theme: 'dark' }, snapshotMarker: 'before' })
      )
      // Keep the connection open so quiescent WAL/SHM files remain inside the archive boundary.
      expect(existsSync(`${databasePath}-wal`)).toBe(true)
      expect(
        parseOrcadSnapshotCapture(
          sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
        )
      ).toBe('captured')
    } finally {
      opened.db.close()
    }

    const changed = openProfileStateDatabase(databasePath, 'p1')
    try {
      importProfileStateJson(
        changed.db,
        JSON.stringify({ settings: { theme: 'light' }, snapshotMarker: 'after' })
      )
    } finally {
      changed.db.close()
    }
    expect(
      parseOrcadSnapshotRestore(
        sh(restoreOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
      )
    ).toBe('restored')

    const restored = openProfileStateDatabase(databasePath, 'p1')
    try {
      expect(JSON.parse(exportProfileStateJson(restored.db))).toEqual({
        settings: { theme: 'dark' },
        snapshotMarker: 'before'
      })
    } finally {
      restored.db.close()
    }
  })

  it('leaves the live daemon runtime dir untouched through capture and restore', () => {
    sh(captureOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    // Daemon tokens can change during rollback; restoring them would break terminal adoption.
    writeFileSync(join(dataDir, 'daemon', 'daemon.sock.token'), 'token-after-restart')
    sh(restoreOrcadStateSnapshotCommand(host, dataDir, snapshotDir, baseDir()))
    expect(readFileSync(join(dataDir, 'daemon', 'daemon.sock.token'), 'utf8')).toBe(
      'token-after-restart'
    )
  })

  it('survives a data root whose path contains a quote and a space', () => {
    const nasty = join(root, `it's a dir`)
    mkdirSync(join(nasty, 'profiles'), { recursive: true })
    writeFileSync(join(nasty, 'orca-profile-index.json'), '{"v":"quoted"}')
    expect(
      parseOrcadSnapshotCapture(
        sh(captureOrcadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe('captured')
    expect(
      orcadSnapshotIsUnchanged(
        sh(compareOrcadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe(true)
    writeFileSync(join(nasty, 'orca-profile-index.json'), '{"v":"changed"}')
    expect(
      orcadSnapshotIsUnchanged(
        sh(compareOrcadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe(false)
    expect(
      parseOrcadSnapshotRestore(
        sh(restoreOrcadStateSnapshotCommand(host, nasty, snapshotDir, baseDir()))
      )
    ).toBe('restored')
    expect(readFileSync(join(nasty, 'orca-profile-index.json'), 'utf8')).toBe('{"v":"quoted"}')
  })
})

describeOnPosix('liveness and stop commands, run for real', () => {
  it('reports a reused PID running something other than this slot as DEAD', () => {
    const stranger = spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' })
    try {
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), String(stranger.pid))
      expect(parseOrcadLiveness(sh(orcadLivenessProbeCommand(host, versionDir)))).toBe('DEAD')
    } finally {
      stranger.kill('SIGKILL')
    }
  })

  // Slim Linux images ship no ps; after a reboot the recorded PID often names a new process (#34149).
  it.runIf(process.platform === 'linux')(
    'reads argv from /proc on a host without ps, so a reused PID is DEAD and the slot is LIVE',
    () => {
      const noPs = 'ps() { return 127; };'
      const stranger = spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' })
      const slot = spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, 'orcad.js')],
        { stdio: 'ignore' }
      )
      try {
        writeFileSync(join(versionDir, ORCAD_PID_FILENAME), String(stranger.pid))
        expect(
          parseOrcadLiveness(sh(`${noPs} ${orcadLivenessProbeCommand(host, versionDir)}`))
        ).toBe('DEAD')
        writeFileSync(join(versionDir, ORCAD_PID_FILENAME), String(slot.pid))
        expect(
          parseOrcadLiveness(sh(`${noPs} ${orcadLivenessProbeCommand(host, versionDir)}`))
        ).toBe('LIVE')
      } finally {
        stranger.kill('SIGKILL')
        slot.kill('SIGKILL')
      }
    }
  )

  // zsh and ksh print ESRCH lowercase; reading that as UNKNOWN left a dead server never restarted (#34149).
  describe('a recorded PID that no longer exists', () => {
    const exitedPid = (): string => sh('echo $$').trim()
    const killSays = (message: string): string => `kill() { echo "${message}" >&2; return 1; };`

    it.each([
      ['bash', 'bash: kill: (4242) - No such process'],
      ['zsh', 'zsh:kill:1: kill 4242 failed: no such process']
    ])('is DEAD when kill answers like %s', (_shell, message) => {
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), exitedPid())
      expect(
        parseOrcadLiveness(
          sh(`${killSays(message)} ${orcadLivenessProbeCommand(host, versionDir)}`)
        )
      ).toBe('DEAD')
    })

    it('stays UNKNOWN when kill is denied rather than told the PID is gone', () => {
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), exitedPid())
      const denied = killSays('zsh:kill:1: kill 4242 failed: operation not permitted')
      expect(
        parseOrcadLiveness(sh(`${denied} ${orcadLivenessProbeCommand(host, versionDir)}`))
      ).toBe('UNKNOWN')
    })

    it.runIf(existsSync('/bin/zsh'))('is DEAD when the login shell is zsh', () => {
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), exitedPid())
      const probe = execFileSync('/bin/zsh', ['-c', orcadLivenessProbeCommand(host, versionDir)], {
        encoding: 'utf8'
      })
      expect(parseOrcadLiveness(probe)).toBe('DEAD')
    })

    // Older bash (e.g. 4.1.17) ignores a prefix `LC_ALL=C` on the `kill` builtin (#79201).
    it('exports LC_ALL=C in a subshell across liveness, launch guard, and readiness wait under non-English locales', () => {
      const dead = exitedPid()
      const zhEnv = {
        ...process.env,
        LANG: 'zh_CN.utf8',
        LC_ALL: 'zh_CN.utf8',
        LANGUAGE: 'zh_CN:zh'
      }
      const livenessCommand = orcadLivenessProbeCommand(host, versionDir)
      const waitCommand = orcadReadinessWaitCommand(host, versionDir, 5)
      const guardCommands = posixSlotLaunchGuardCommands({
        host,
        lockPath: join(root, 'launch.lock'),
        pidFile: join(versionDir, ORCAD_PID_FILENAME),
        readinessFile: join(versionDir, ORCAD_READINESS_FILENAME),
        slotBootTag: 'tag',
        crossNsProbe: 'echo UNKNOWN',
        launcher: join(versionDir, 'orcad.js'),
        server: join(versionDir, 'orcad-server.js'),
        standalone: join(versionDir, 'orcad')
      }).join(' ')

      for (const script of [livenessCommand, waitCommand, guardCommands]) {
        expect(script).toContain('$(export LC_ALL=C; kill -0 ')
        expect(script).not.toContain('LC_ALL=C kill -0')
      }

      // Liveness probe classifies dead PID as DEAD and preserves the parent shell's locale.
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), dead)
      const livenessOut = execFileSync(
        '/bin/sh',
        ['-c', `${livenessCommand}; printf 'PARENT_LC_ALL=%s\\n' "$LC_ALL"`],
        { encoding: 'utf8', env: zhEnv }
      )
      const [livenessLine, localeLine] = livenessOut.trim().split('\n')
      expect(parseOrcadLiveness(livenessLine ?? '')).toBe('DEAD')
      expect(localeLine).toBe('PARENT_LC_ALL=zh_CN.utf8')

      // Launch guard's orcad_pid_state returns 1 for a dead PID, 0 for a live PID, and keeps parent LC_ALL.
      const pidStateFn = /orcad_pid_state\(\) \{.*?return 0; \};/u.exec(guardCommands)?.[0]
      expect(pidStateFn).toBeDefined()
      const deadGuard = spawnSync(
        '/bin/sh',
        ['-c', `${pidStateFn} orcad_pid_state ${dead}; rc=$?; printf '%s:%s\\n' "$rc" "$LC_ALL"`],
        { encoding: 'utf8', env: zhEnv }
      )
      expect(deadGuard.stdout.trim()).toBe('1:zh_CN.utf8')
      const liveGuard = spawnSync('/bin/sh', ['-c', `${pidStateFn} orcad_pid_state $$`], {
        encoding: 'utf8',
        env: zhEnv
      })
      expect(liveGuard.status).toBe(0)

      // Readiness wait detects an early exit immediately under non-English locales.
      writeFileSync(join(versionDir, ORCAD_PID_MACHINE_FILENAME), `boot-1\n${sh('uname -n')}`)
      const fakeBootId =
        'cat() { [ "$1" = /proc/sys/kernel/random/boot_id ] && { echo boot-1; return 0; }; command cat "$@"; };'
      const waitOut = execFileSync('/bin/sh', ['-c', `${fakeBootId} ${waitCommand}`], {
        encoding: 'utf8',
        env: zhEnv
      })
      expect(orcadLaunchExitedDuringWait(host, waitOut)).toBe(true)
    })
  })

  it.each(['orcad.js', 'orcad-server.js'])(
    'reports LIVE and stops a running %s even without entry files',
    async (entry) => {
      const child = spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, entry)],
        { stdio: 'ignore' }
      )
      try {
        writeFileSync(join(versionDir, ORCAD_PID_FILENAME), String(child.pid))
        expect(parseOrcadLiveness(sh(orcadLivenessProbeCommand(host, versionDir)))).toBe('LIVE')

        const exited = new Promise<NodeJS.Signals | null>((resolve) =>
          child.once('exit', (_code, signal) => resolve(signal))
        )
        expect(
          parseOrcadStopOutcome(
            sh(stopOrcadCommand(host, versionDir, { waitSeconds: 10, justLaunched: true }))
          )
        ).toBe('stopped')
        expect(await exited).toBe('SIGTERM')
        expect(parseOrcadLiveness(sh(orcadLivenessProbeCommand(host, versionDir)))).toBe('DEAD')
      } finally {
        child.kill('SIGKILL')
      }
    }
  )

  it('stops a corroborated slot whose readiness has extra stdout lines and unconsumed stop requests', async () => {
    const serverEntry = join(versionDir, 'orcad-server.js')
    writeFileSync(
      serverEntry,
      'process.on("SIGTERM", () => process.exit(0)); setTimeout(() => {}, 30000)\n'
    )
    const child = spawn(process.execPath, [serverEntry, '--json'], { stdio: 'ignore' })
    try {
      const readyLine = JSON.stringify({
        type: 'orca_server_ready',
        runtimeId: 'rt-stop-fallback',
        boundEndpoint: 'ws://127.0.0.1:6768',
        health: { pid: child.pid, stopRequests: 1 }
      })
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), String(child.pid))
      writeFileSync(
        join(versionDir, ORCAD_READINESS_FILENAME),
        `banner line\n{"other":true}\n${readyLine}\n${'x'.repeat(300_000)}\n`
      )
      const exited = new Promise<number | null>((resolve) =>
        child.once('exit', (code) => resolve(code))
      )
      expect(
        parseOrcadStopOutcome(
          sh(stopOrcadCommand(host, versionDir, { waitSeconds: 6, nodePath: process.execPath }))
        )
      ).toBe('stopped')
      expect(await exited).toBe(0)
      expect(existsSync(join(versionDir, ORCAD_STOP_REQUEST_FILENAME))).toBe(false)
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('refuses fallback SIGTERM when the recorded PID belongs to an unrelated process', async () => {
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    })
    try {
      const readyLine = JSON.stringify({
        type: 'orca_server_ready',
        runtimeId: 'rt-recycled',
        boundEndpoint: 'ws://127.0.0.1:6768',
        health: { pid: unrelated.pid, stopRequests: 1 }
      })
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), String(unrelated.pid))
      writeFileSync(join(versionDir, ORCAD_READINESS_FILENAME), `${readyLine}\n`)
      expect(
        parseOrcadStopOutcome(
          sh(stopOrcadCommand(host, versionDir, { waitSeconds: 2, nodePath: process.execPath }))
        )
      ).toBe('still-running')
      // Unrelated process must still be alive, and the stop request is kept in case a slow orcad is polling it.
      expect(unrelated.exitCode).toBeNull()
      expect(() => process.kill(unrelated.pid!, 0)).not.toThrow()
      expect(existsSync(join(versionDir, ORCAD_STOP_REQUEST_FILENAME))).toBe(true)
    } finally {
      unrelated.kill('SIGKILL')
    }
  })

  // kill -0 alone would keep exited zombies live, blocking stop completion and GC.
})

describeOnPosix('commands on a distro without awk or ps (#65477)', () => {
  const both = (command: string): string => {
    const [withTools, withoutTools] = ['', WITHOUT_AWK_OR_PS].map((shadow) =>
      sh(`${shadow} ${command}`)
    )
    expect(withoutTools).toBe(withTools)
    return withTools ?? ''
  }

  it('lists only install and tombstone dirs for GC, at most the cap', () => {
    const base = join(root, 'gc')
    for (const name of [
      'orcad-0.1.0+aa01',
      'orcad-0.2.0+bb01.gc-tombstone.1.2',
      'orcad-junk',
      'relay-0.1.0'
    ]) {
      mkdirSync(join(base, name), { recursive: true })
    }
    writeFileSync(join(base, 'orcad-0.3.0'), 'a file, not a dir')
    const list = listRemoteInstallBaseDirsCommand(host, base, ORCAD_INSTALL_MODEL)
    expect(both(list).trim().split('\n').sort()).toEqual([
      'orcad-0.1.0+aa01',
      'orcad-0.2.0+bb01.gc-tombstone.1.2'
    ])
    for (let index = 0; index < MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES + 6; index++) {
      mkdirSync(join(base, `orcad-1.0.${index}`))
    }
    expect(both(list).trim().split('\n')).toHaveLength(MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES)
    expect(
      both(listRemoteInstallBaseDirsCommand(host, join(root, 'none'), ORCAD_INSTALL_MODEL))
    ).toBe('')
  })

  it('reads the build hash from the slot marker or by hashing the entry', () => {
    const hashOf = (): string => both(remoteOrcadBuildHashCommand(host, versionDir)).trim()
    writeFileSync(join(versionDir, ORCAD_LAUNCHER_FILENAME), 'launcher bytes')
    const launcherHash = createHash('sha256').update('launcher bytes').digest('hex').slice(0, 16)
    expect(hashOf()).toBe(`${ORCAD_BUILD_HASH_MARKER} ${launcherHash}`)
    writeFileSync(join(versionDir, 'orcad'), 'standalone bytes')
    writeFileSync(join(versionDir, ORCAD_BUILD_HASH_FILENAME), '0123456789abcdef\n')
    expect(hashOf()).toBe(`${ORCAD_BUILD_HASH_MARKER} 0123456789abcdef`)
  })

  // comm sits in parens and may hold spaces, parens and ") " itself; fields count from the last one.
  it('reads the boot identity past a comm with spaces and parens', () => {
    const proc = join(root, 'proc')
    mkdirSync(join(proc, 'sys', 'kernel', 'random'), { recursive: true })
    mkdirSync(join(proc, '1'))
    writeFileSync(join(proc, 'sys', 'kernel', 'random', 'boot_id'), 'boot-7\n')
    const identity = (stat: string): string => {
      writeFileSync(join(proc, '1', 'stat'), stat)
      const identity = both(
        `${posixCurrentBootIdentityAssignment(host, 'boot', proc)} printf %s "$boot"`
      )
      // Golden: the sed and awk read this replaced.
      const ticks = sh(`sed 's/^.*) //' '${join(proc, '1', 'stat')}' | awk '{ print $20 }'`).trim()
      expect(identity).toBe(ticks ? `linux:boot-7:${ticks}` : '')
      return identity
    }
    const fields = 'S 0 1 1 0 -1 4194560 100 0 0 0 0 0 0 0 20 0 1 0 4242 1000 50\n'
    expect(identity(`1 (systemd) ${fields}`)).toBe('linux:boot-7:4242')
    expect(identity(`1 (my (init) 9 9 9) ${fields}`)).toBe('linux:boot-7:4242')
    expect(identity(`1 (x) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20) ${fields}`)).toBe(
      'linux:boot-7:4242'
    )
    expect(identity('1 (init) S 0 1\n')).toBe('')
  })

  it('sums snapshot space in the shell', () => {
    const command = orcadSnapshotSpaceCommand(host, dataDir, join(root, 'snapshots'), baseDir(), [])
    // Free space moves between runs; the sums must not.
    const [withTools, withoutTools] = ['', WITHOUT_AWK_OR_PS].map((shadow) => {
      const space = parseOrcadSnapshotSpace(sh(`${shadow} ${command ?? ''}`))
      return space && { neededKb: space.neededKb, reclaimKb: space.reclaimKb }
    })
    expect(withoutTools).toEqual(withTools)
    expect(withTools?.neededKb).toBeGreaterThan(0)
    expect(withTools?.reclaimKb).toBe(0)
  })

  it.runIf(process.platform === 'linux')('reads the boot time from /proc/stat', () => {
    const [withTools, withoutTools] = ['', WITHOUT_AWK_OR_PS].map((shadow) =>
      sh(`${shadow} ${ORCAD_MACHINE_BOOT_COMMAND}`).trim().split('\n')
    )
    expect(withTools).toHaveLength(5)
    // The last line is the clock, read a moment apart.
    expect(withoutTools?.slice(0, 4)).toEqual(withTools?.slice(0, 4))
    expect(withTools?.[3]).toMatch(/^\d+$/u)
  })

  // A launch that died before its parent reaped it is a zombie; without ps, /proc shows it.
  it.runIf(process.platform === 'linux')(
    'sees a launch exit during the readiness wait',
    async () => {
      // Hold the child on stdin until exec replaces the shell that might otherwise reap it.
      const parent = spawn(
        '/bin/sh',
        ['-c', 'exec 3<&0; read -r release <&3 & echo $!; exec sleep 30'],
        {
          stdio: ['pipe', 'pipe', 'ignore']
        }
      )
      try {
        const zombie = await new Promise<string>((resolve) =>
          parent.stdout.once('data', (data: Buffer) => resolve(data.toString().trim()))
        )
        await expect
          .poll(() => readFileSync(`/proc/${parent.pid}/comm`, 'utf8').trim())
          .toBe('sleep')
        parent.stdin.end()
        await expect
          .poll(() => readFileSync(`/proc/${zombie}/stat`, 'utf8').split(') ').at(-1)?.[0])
          .toBe('Z')
        writeFileSync(join(versionDir, ORCAD_PID_FILENAME), zombie)
        writeFileSync(
          join(versionDir, ORCAD_PID_MACHINE_FILENAME),
          sh(ORCAD_LAUNCH_MACHINE_COMMAND)
        )
        for (const shadow of ['', WITHOUT_AWK_OR_PS]) {
          const output = sh(`${shadow} ${orcadReadinessWaitCommand(host, versionDir, 5)}`)
          expect(orcadLaunchExitedDuringWait(host, output)).toBe(true)
        }
      } finally {
        parent.stdin.destroy()
        parent.kill('SIGKILL')
      }
    }
  )
})
