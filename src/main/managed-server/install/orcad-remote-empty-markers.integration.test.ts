// Run the liveness probe in /bin/sh against PID and readiness markers that name no process (#51014).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  orcadLaunchCommand,
  orcadLivenessProbeCommand,
  parseOrcadLiveness
} from './orcad-remote-launch'
import {
  orcadLaunchExitedDuringWait,
  orcadReadinessWaitCommand,
  parseOrcadReadinessWaitOutput
} from './orcad-remote-readiness-wait'
import { parseOrcadStopOutcome, stopOrcadCommand } from './orcad-remote-process-control'
import { writeOrcadPidAtomicallyCommand } from './orcad-remote-pid-marker'
import {
  ORCAD_PID_FILENAME,
  ORCAD_READINESS_FILENAME,
  orcadStagedPidFilename,
  orcadStagedPidMachineFilename,
  orcadStagedReadinessFilename
} from './orcad-remote-host-support'
import { publishManagedOrcadSlotMetadata } from '../../orcad/serve-startup/orcad-slot-metadata-publish'
import { ORCAD_MANAGED_SLOT_DIR_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const host = getRemoteHostPlatform('linux-x64')
let root = ''
let versionDir = ''
const children: ChildProcess[] = []
const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

function probe(prefix = ''): string {
  const command = `${prefix} ${orcadLivenessProbeCommand(host, versionDir)}`
  return parseOrcadLiveness(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }))
}

function writeMarkers(pid: string): void {
  writeFileSync(join(versionDir, ORCAD_PID_FILENAME), pid)
  writeFileSync(join(versionDir, ORCAD_READINESS_FILENAME), '')
}

function runSlotEntry(entry: string): void {
  children.push(
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, entry)], {
      stdio: 'ignore'
    })
  )
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orcad-markers-'))
  versionDir = join(root, '.orca-remote', 'orcad-0.1.0+old')
  mkdirSync(versionDir, { recursive: true })
})

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  rmSync(root, { recursive: true, force: true })
})

describeOnPosix('liveness of a slot whose markers name no PID', () => {
  it.each([
    ['zero-byte', ''],
    ['non-numeric', 'garbage']
  ])('is DEAD with a %s PID file when nothing runs the slot', (_kind, pid) => {
    writeMarkers(pid)
    expect(probe()).toBe('DEAD')
  })

  it('is DEAD with only a zero-byte readiness file left', () => {
    writeFileSync(join(versionDir, ORCAD_READINESS_FILENAME), '')
    expect(probe()).toBe('DEAD')
  })

  it.each(['orcad.js', 'orcad-server.js'])(
    'stays UNKNOWN while a process still runs the slot %s',
    (entry) => {
      writeMarkers('')
      runSlotEntry(entry)
      expect(probe()).toBe('UNKNOWN')
    }
  )

  it('is not kept UNKNOWN by a process running another slot', () => {
    writeMarkers('')
    children.push(
      spawn(
        process.execPath,
        [
          '-e',
          'setTimeout(() => {}, 30000)',
          join(root, '.orca-remote', 'orcad-0.1.0+new', 'orcad.js')
        ],
        { stdio: 'ignore' }
      )
    )
    expect(probe()).toBe('DEAD')
  })

  // Without /proc the probe lists processes with ps; if that fails too it cannot prove the slot stopped.
  it.runIf(!existsSync('/proc/self/cmdline'))(
    'stays UNKNOWN when processes cannot be listed',
    () => {
      writeMarkers('')
      expect(probe('ps() { return 127; };')).toBe('UNKNOWN')
    }
  )

  // tr stands in for any cmdline read that fails while the process still exists.
  it.runIf(existsSync('/proc/self/cmdline'))(
    'stays UNKNOWN when a listed process argv cannot be read from /proc',
    () => {
      writeMarkers('')
      expect(probe('tr() { return 127; };')).toBe('UNKNOWN')
    }
  )
})

describeOnPosix('PID marker writes', () => {
  it('leaves no PID file, not an empty one, when the write fails', () => {
    const pidFile = join(versionDir, ORCAD_PID_FILENAME)
    const write = writeOrcadPidAtomicallyCommand('4242', '$orcad_pid')
    execFileSync('/bin/sh', ['-c', `orcad_pid='${pidFile}'; echo() { return 1; }; ${write} || :`])
    expect(existsSync(pidFile)).toBe(false)
    execFileSync('/bin/sh', ['-c', `orcad_pid='${pidFile}'; ${write}`])
    expect(readFileSync(pidFile, 'utf8')).toBe('4242\n')
  })

  const launch = (detach: 'nohup' | 'setsid', slot: string, launchId: string): string => {
    writeFileSync(join(versionDir, 'orcad.js'), slot)
    return orcadLaunchCommand(
      host,
      {
        remoteInstallDir: versionDir,
        nodePath: process.execPath,
        fullVersion: '0.1.0+old',
        userDataDir: join(root, '.orca'),
        bindHost: '127.0.0.1',
        port: 0,
        activationRoot: join(root, '.orca-remote')
      },
      detach,
      [],
      launchId
    )
  }

  // Launch must write per-launch staged files so a failed PID write never clobbers a live slot (#59592).
  it.each([
    // The nohup write runs in the launching shell, so a shell function can fail it.
    ['nohup', 'mv() { return 1; };', false],
    // The setsid write runs in the detached child; a setsid that never starts it fails it.
    ['setsid', '', true]
  ] as const)(
    'a %s launch whose staged PID write fails leaves no staged PID and preserves existing slot markers',
    (detach, prefix, failSetsid) => {
      const existingReadiness = `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' })}\n`
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), '4242\n')
      writeFileSync(join(versionDir, ORCAD_READINESS_FILENAME), existingReadiness)
      const fakeBin = join(root, 'bin')
      mkdirSync(fakeBin)
      writeFileSync(join(fakeBin, 'setsid'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      const launchId = `fail-${detach}`
      const command = launch(detach, 'process.exit(0)', launchId)
      execFileSync('/bin/sh', ['-c', `${prefix} ${command} || :`], {
        stdio: 'ignore',
        env: failSetsid ? { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` } : process.env
      })
      expect(existsSync(join(versionDir, orcadStagedPidFilename(launchId)))).toBe(false)
      expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8')).toBe('4242\n')
      expect(readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8')).toBe(
        existingReadiness
      )
    }
  )

  it('a nohup launch promotes staged readiness and PID once ready and duplicate lock rejection preserves live markers', async () => {
    const firstLaunchId = 'live-run-1'
    const firstReadiness = JSON.stringify({
      type: 'orca_server_ready',
      runtimeId: 'rt-1',
      boundEndpoint: 'ws://127.0.0.1:6800',
      advertisedEndpoint: null,
      managedWslCliReconciliation: 'settled',
      pairing: { available: false, reason: 'disabled_by_operator', guidance: '' }
    })
    const command = launch(
      'nohup',
      `process.stdout.write(${JSON.stringify(`${firstReadiness}\n`)}); setTimeout(() => {}, 30000)`,
      firstLaunchId
    )
    const launched = Number(
      execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).trim().split('\n').pop()
    )
    try {
      const waitOutput = execFileSync(
        '/bin/sh',
        ['-c', orcadReadinessWaitCommand(host, versionDir, 10, { launchId: firstLaunchId })],
        { encoding: 'utf8' }
      )
      const parsed = parseOrcadReadinessWaitOutput(host, waitOutput)
      expect(parsed.state).toBe('ready')
      expect(readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8')).toContain(
        'ws://127.0.0.1:6800'
      )
      expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8').trim()).toBe(
        String(launched)
      )
      expect(existsSync(join(versionDir, orcadStagedReadinessFilename(firstLaunchId)))).toBe(false)
      expect(existsSync(join(versionDir, orcadStagedPidFilename(firstLaunchId)))).toBe(false)
      expect(probe()).toBe('LIVE')

      // Simulate a duplicate launch whose orcad exits immediately on orcad_instance_lock_held.
      const dupLaunchId = 'dup-lock-held'
      const dupCommand = launch(
        'nohup',
        'process.stderr.write("code: \'orcad_instance_lock_held\'\\n"); process.exit(1)',
        dupLaunchId
      )
      execFileSync('/bin/sh', ['-c', dupCommand], { encoding: 'utf8' })
      // Simulate Linux boot identity match so orcad_launch_exited cleans up the failed duplicate's staged files.
      writeFileSync(join(versionDir, orcadStagedPidMachineFilename(dupLaunchId)), 'test-machine\n')
      const dupWait = execFileSync(
        '/bin/sh',
        [
          '-c',
          `cat() { if [ "$1" = "/proc/sys/kernel/random/boot_id" ]; then printf 'test-'; else command cat "$@"; fi; }; uname() { printf 'machine\\n'; }; ${orcadReadinessWaitCommand(host, versionDir, 5, { launchId: dupLaunchId })}`
        ],
        { encoding: 'utf8' }
      )
      expect(orcadLaunchExitedDuringWait(host, dupWait)).toBe(true)
      // Live instance's canonical PID and readiness must remain completely untouched.
      expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8').trim()).toBe(
        String(launched)
      )
      expect(readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8')).toContain(
        'ws://127.0.0.1:6800'
      )
      expect(probe()).toBe('LIVE')
      expect(existsSync(join(versionDir, orcadStagedReadinessFilename(dupLaunchId)))).toBe(false)
      expect(existsSync(join(versionDir, orcadStagedPidFilename(dupLaunchId)))).toBe(false)
      expect(existsSync(join(versionDir, orcadStagedPidMachineFilename(dupLaunchId)))).toBe(false)
    } finally {
      // Number('') is 0, and kill(0) would signal this test's whole process group.
      if (Number.isInteger(launched) && launched > 0) {
        try {
          process.kill(launched, 'SIGKILL')
        } catch {}
      }
    }
  })

  it('publishManagedOrcadSlotMetadata atomically writes canonical slot markers after readiness', () => {
    const line = `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' })}\n`
    publishManagedOrcadSlotMetadata(
      line,
      { mode: 'json' },
      { [ORCAD_MANAGED_SLOT_DIR_ENV]: versionDir }
    )
    expect(readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8')).toBe(line)
    expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8')).toBe(`${process.pid}\n`)
  })

  it('justLaunched stop finds and cleans up an unpromoted staged launch', () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    })
    children.push(child)
    const launchId = 'hung-candidate'
    writeFileSync(join(versionDir, orcadStagedPidFilename(launchId)), `${child.pid}\n`)
    writeFileSync(join(versionDir, orcadStagedReadinessFilename(launchId)), '')
    const outcome = parseOrcadStopOutcome(
      execFileSync(
        '/bin/sh',
        ['-c', stopOrcadCommand(host, versionDir, { waitSeconds: 5, justLaunched: true })],
        {
          encoding: 'utf8'
        }
      )
    )
    expect(outcome).toBe('stopped')
    expect(existsSync(join(versionDir, orcadStagedPidFilename(launchId)))).toBe(false)
    expect(existsSync(join(versionDir, orcadStagedReadinessFilename(launchId)))).toBe(false)
  })
})
