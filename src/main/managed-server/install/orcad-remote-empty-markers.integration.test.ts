// Run the liveness probe in /bin/sh against PID and readiness markers that name no process (#51014).
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  orcadLaunchCommand,
  orcadLivenessProbeCommand,
  orcadManagedLaunchEnv,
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
  ORCAD_LAUNCH_ID_FILENAME,
  ORCAD_PID_FILENAME,
  ORCAD_READINESS_FILENAME,
  ORCAD_WINDOWS_PROCESS_FILENAME,
  orcadStagedPidFilename,
  orcadStagedPidMachineFilename,
  orcadStagedReadinessFilename,
  orcadStagedWindowsProcessFilename
} from './orcad-remote-host-support'
import {
  ORCAD_WINDOWS_HOST_SCRIPT,
  ORCAD_WINDOWS_READINESS_MARKER
} from '../host-state/orcad-windows-host-script'
import { ORCAD_WINDOWS_PROCESS_TREE_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { publishManagedOrcadSlotMetadata } from '../../orcad/serve-startup/orcad-slot-metadata-publish'
import { acquireOrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock'
import { ServeReadinessPublisher } from '../../server/serve-readiness'
import { ORCAD_MANAGED_SLOT_DIR_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_SERVER_LAUNCH_ENV_KEYS } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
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
      expect(readFileSync(join(versionDir, ORCAD_LAUNCH_ID_FILENAME), 'utf8').trim()).toBe(
        firstLaunchId
      )
      expect(probe()).toBe('LIVE')

      // Retrying readiness wait with the same launchId after promotion still sees canonical readiness.
      const retryOutput = execFileSync(
        '/bin/sh',
        ['-c', orcadReadinessWaitCommand(host, versionDir, 1, { launchId: firstLaunchId })],
        { encoding: 'utf8' }
      )
      expect(parseOrcadReadinessWaitOutput(host, retryOutput).state).toBe('ready')
      // A different launchId must not misread the promoted canonical readiness.
      const otherWait = execFileSync(
        '/bin/sh',
        ['-c', orcadReadinessWaitCommand(host, versionDir, 0, { launchId: 'different-launch' })],
        { encoding: 'utf8' }
      )
      expect(parseOrcadReadinessWaitOutput(host, otherWait).state).toBe('pending')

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

  it('publishManagedOrcadSlotMetadata preserves exact slotDir whitespace and requires holding orcad.lock', async () => {
    const spacedDir = join(root, 'orca-slot ')
    const trimmedDir = join(root, 'orca-slot')
    mkdirSync(spacedDir, { recursive: true })
    mkdirSync(trimmedDir, { recursive: true })
    const userDataDir = join(root, 'user-data-lock')
    const line = `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' })}\n`
    const lock = acquireOrcadInstanceLock(userDataDir)
    try {
      publishManagedOrcadSlotMetadata(
        line,
        { mode: 'json' },
        { [ORCAD_MANAGED_SLOT_DIR_ENV]: spacedDir, ORCA_USER_DATA: userDataDir }
      )
      expect(readFileSync(join(spacedDir, ORCAD_READINESS_FILENAME), 'utf8')).toBe(line)
      expect(readFileSync(join(spacedDir, ORCAD_PID_FILENAME), 'utf8')).toBe(`${process.pid}\n`)
      expect(existsSync(join(trimmedDir, ORCAD_READINESS_FILENAME))).toBe(false)
    } finally {
      lock.release()
    }

    // Releasing orcad.lock while stdout write is pending must not overwrite a successor's markers.
    const successorDir = join(root, 'slot-after-release')
    mkdirSync(successorDir, { recursive: true })
    const successorReadiness = `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6999' })}\n`
    writeFileSync(join(successorDir, ORCAD_READINESS_FILENAME), successorReadiness)
    writeFileSync(join(successorDir, ORCAD_PID_FILENAME), '99999\n')
    const prevSlotEnv = process.env[ORCAD_MANAGED_SLOT_DIR_ENV]
    const prevUserDataEnv = process.env.ORCA_USER_DATA
    const lock2 = acquireOrcadInstanceLock(userDataDir)
    let resolveWrite!: () => void
    const publisher = new ServeReadinessPublisher(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve
        })
    )
    try {
      process.env[ORCAD_MANAGED_SLOT_DIR_ENV] = successorDir
      process.env.ORCA_USER_DATA = userDataDir
      const publishing = publisher.publish(
        {
          runtimeId: 'rt-stopping',
          boundEndpoint: 'ws://127.0.0.1:6801',
          advertisedEndpoint: null,
          managedWslCliReconciliation: 'settled',
          pairing: { available: false, reason: 'disabled_by_operator', guidance: '' }
        },
        { mode: 'json' }
      )
      // Simulate shutdown releasing orcad.lock before stdout write completes.
      lock2.release()
      resolveWrite()
      await publishing
      expect(readFileSync(join(successorDir, ORCAD_READINESS_FILENAME), 'utf8')).toBe(
        successorReadiness
      )
      expect(readFileSync(join(successorDir, ORCAD_PID_FILENAME), 'utf8')).toBe('99999\n')
    } finally {
      lock2.release()
      if (prevSlotEnv === undefined) {
        delete process.env[ORCAD_MANAGED_SLOT_DIR_ENV]
      } else {
        process.env[ORCAD_MANAGED_SLOT_DIR_ENV] = prevSlotEnv
      }
      if (prevUserDataEnv === undefined) {
        delete process.env.ORCA_USER_DATA
      } else {
        process.env.ORCA_USER_DATA = prevUserDataEnv
      }
    }
  })

  it('scrubs ORCAD_MANAGED_SLOT_DIR_ENV from hosted terminals while keeping it in managed launch env', () => {
    expect(ORCAD_SERVER_LAUNCH_ENV_KEYS).toContain(ORCAD_MANAGED_SLOT_DIR_ENV)
    const launchEnv = orcadManagedLaunchEnv({
      remoteInstallDir: versionDir,
      nodePath: process.execPath,
      fullVersion: '0.1.0+old',
      userDataDir: join(root, '.orca'),
      bindHost: '127.0.0.1',
      port: 6768,
      activationRoot: join(root, '.orca-remote')
    })
    expect(launchEnv).toContainEqual([ORCAD_MANAGED_SLOT_DIR_ENV, versionDir])
  })

  it('justLaunched stop selects exact launchId over dead canonical PID and ignores later-sorting leftover staged PIDs', () => {
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
    // Dead canonical PID from an earlier run on a reused slot.
    writeFileSync(join(versionDir, ORCAD_PID_FILENAME), `${dead.pid}\n`)
    // Unrelated live process whose PID sits in a leftover staged file sorting after the current launchId.
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    })
    children.push(unrelated)
    writeFileSync(join(versionDir, orcadStagedPidFilename('zzz-leftover')), `${unrelated.pid}\n`)

    const candidate = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, 'orcad.js')],
      { stdio: 'ignore' }
    )
    children.push(candidate)
    const launchId = 'aaa-current'
    writeFileSync(join(versionDir, orcadStagedPidFilename(launchId)), `${candidate.pid}\n`)
    writeFileSync(join(versionDir, orcadStagedReadinessFilename(launchId)), '')

    const outcome = parseOrcadStopOutcome(
      execFileSync(
        '/bin/sh',
        [
          '-c',
          stopOrcadCommand(host, versionDir, { waitSeconds: 5, justLaunched: true, launchId })
        ],
        { encoding: 'utf8' }
      )
    )
    expect(outcome).toBe('stopped')
    expect(existsSync(join(versionDir, orcadStagedPidFilename(launchId)))).toBe(false)
    expect(existsSync(join(versionDir, orcadStagedReadinessFilename(launchId)))).toBe(false)
    // Unrelated leftover process must not be signalled and canonical dead PID remains untouched.
    expect(() => process.kill(unrelated.pid!, 0)).not.toThrow()
    expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8')).toBe(`${dead.pid}\n`)
  })

  it('justLaunched stop refuses to signal a reused staged PID or foreign machine marker', () => {
    const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore'
    })
    children.push(unrelated)
    const reusedLaunchId = 'reused-pid-launch'
    writeFileSync(join(versionDir, orcadStagedPidFilename(reusedLaunchId)), `${unrelated.pid}\n`)
    const reusedOutcome = parseOrcadStopOutcome(
      execFileSync(
        '/bin/sh',
        [
          '-c',
          stopOrcadCommand(host, versionDir, {
            waitSeconds: 5,
            justLaunched: true,
            launchId: reusedLaunchId
          })
        ],
        { encoding: 'utf8' }
      )
    )
    expect(reusedOutcome).toBe('already-exited')
    expect(() => process.kill(unrelated.pid!, 0)).not.toThrow()

    const candidate = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 30000)', join(versionDir, 'orcad.js')],
      { stdio: 'ignore' }
    )
    children.push(candidate)
    const foreignLaunchId = 'foreign-machine-launch'
    writeFileSync(join(versionDir, orcadStagedPidFilename(foreignLaunchId)), `${candidate.pid}\n`)
    writeFileSync(
      join(versionDir, orcadStagedPidMachineFilename(foreignLaunchId)),
      'other-boot-id\nother-host\n'
    )
    const foreignOutcome = parseOrcadStopOutcome(
      execFileSync(
        '/bin/sh',
        [
          '-c',
          stopOrcadCommand(host, versionDir, {
            waitSeconds: 5,
            justLaunched: true,
            launchId: foreignLaunchId
          })
        ],
        { encoding: 'utf8' }
      )
    )
    expect(foreignOutcome).toBe('unknown')
    expect(() => process.kill(candidate.pid!, 0)).not.toThrow()
  })

  it('Windows host script retries process-record promotion and fails instead of returning ready on persistent error', () => {
    const scriptPath = join(root, 'host-script.js')
    writeFileSync(scriptPath, ORCAD_WINDOWS_HOST_SCRIPT)
    const stagedReadiness = join(versionDir, orcadStagedReadinessFilename('win-1'))
    const targetReadiness = join(versionDir, ORCAD_READINESS_FILENAME)
    const stagedProc = join(versionDir, orcadStagedWindowsProcessFilename('win-1'))
    const targetProc = join(versionDir, ORCAD_WINDOWS_PROCESS_FILENAME)
    const readyLine = `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' })}\n`
    writeFileSync(stagedReadiness, readyLine)
    writeFileSync(stagedProc, JSON.stringify({ pid: 4242, creationTimeMs: 12345 }))

    // Inject two transient EPERM errors on renaming stagedProc -> targetProc; promotion must retry and succeed.
    const transientPreload = join(root, 'transient-eperm.cjs')
    writeFileSync(
      transientPreload,
      `const fs = require('fs'); let n = 0; const orig = fs.renameSync.bind(fs);
fs.renameSync = (a, b) => { if (a === ${JSON.stringify(stagedProc)} && n++ < 2) { const e = new Error('locked'); e.code = 'EPERM'; throw e; } return orig(a, b); };`
    )
    const okRun = spawnSync(
      process.execPath,
      [
        '-r',
        transientPreload,
        scriptPath,
        'readiness-wait',
        stagedReadiness,
        '262144',
        '1',
        targetReadiness,
        stagedProc,
        targetProc
      ],
      { encoding: 'utf8' }
    )
    expect(okRun.status).toBe(0)
    expect(okRun.stdout).toContain(ORCAD_WINDOWS_READINESS_MARKER)
    expect(JSON.parse(readFileSync(targetProc, 'utf8'))).toEqual({
      pid: 4242,
      creationTimeMs: 12345
    })
    expect(readFileSync(targetReadiness, 'utf8')).toBe(readyLine)

    // Persistent EPERM on stagedProc must fail non-zero and leave canonical readiness untouched.
    const stagedReadiness2 = join(versionDir, orcadStagedReadinessFilename('win-2'))
    const stagedProc2 = join(versionDir, orcadStagedWindowsProcessFilename('win-2'))
    const newReadyLine = `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6899' })}\n`
    writeFileSync(stagedReadiness2, newReadyLine)
    writeFileSync(stagedProc2, JSON.stringify({ pid: 9999, creationTimeMs: 54321 }))
    const persistPreload = join(root, 'persist-eperm.cjs')
    writeFileSync(
      persistPreload,
      `const fs = require('fs'); const orig = fs.renameSync.bind(fs);
fs.renameSync = (a, b) => { if (a === ${JSON.stringify(stagedProc2)}) { const e = new Error('locked'); e.code = 'EPERM'; throw e; } return orig(a, b); };`
    )
    const failRun = spawnSync(
      process.execPath,
      [
        '-r',
        persistPreload,
        scriptPath,
        'readiness-wait',
        stagedReadiness2,
        '262144',
        '1',
        targetReadiness,
        stagedProc2,
        targetProc
      ],
      { encoding: 'utf8' }
    )
    expect(failRun.status).not.toBe(0)
    expect(failRun.stdout).not.toContain(ORCAD_WINDOWS_READINESS_MARKER)
    expect(readFileSync(targetReadiness, 'utf8')).toBe(readyLine)
  })

  it('Windows host script stop discovers and stops an unpromoted staged candidate without touching incumbent', () => {
    const winHost = getRemoteHostPlatform('win32-x64')
    const winStopCmd = stopOrcadCommand(winHost, 'C:\\Users\\dev\\.orca-remote\\orcad-0.1.0', {
      waitSeconds: 5,
      justLaunched: true,
      launchId: 'win-cand-1'
    })
    expect(winStopCmd).toContain(orcadStagedWindowsProcessFilename('win-cand-1'))
    expect(winStopCmd).toContain(orcadStagedReadinessFilename('win-cand-1'))

    const scriptPath = join(root, 'host-script-stop.js')
    writeFileSync(scriptPath, ORCAD_WINDOWS_HOST_SCRIPT)
    const stagedProcName = orcadStagedWindowsProcessFilename('win-cand-1')
    const stagedReadinessName = orcadStagedReadinessFilename('win-cand-1')
    // No canonical .orcad-process.json exists yet (unready candidate exceeded readiness deadline).
    writeFileSync(
      join(versionDir, stagedProcName),
      JSON.stringify({ pid: process.pid, creationTimeMs: 77777 })
    )
    writeFileSync(join(versionDir, stagedReadinessName), '')
    // Intercept the native .node addon load so the real Windows host script stop op runs on any OS.
    const addonPreload = join(root, 'win-process-tree-preload.cjs')
    writeFileSync(
      addonPreload,
      `const Module = require('module'); const fs = require('fs'); const path = require('path');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (typeof request === 'string' && request.endsWith(${JSON.stringify(ORCAD_WINDOWS_PROCESS_TREE_FILENAME)})) {
    return { getProcessCreationTime: () => fs.existsSync(path.join(${JSON.stringify(versionDir)}, ${JSON.stringify(ORCAD_STOP_REQUEST_FILENAME)})) ? 99999 : 77777 };
  }
  return origLoad.apply(this, arguments);
};`
    )
    const stopRun = spawnSync(
      process.execPath,
      [
        '-r',
        addonPreload,
        scriptPath,
        'stop',
        versionDir,
        '2',
        '1',
        stagedProcName,
        stagedReadinessName
      ],
      { encoding: 'utf8' }
    )
    expect(stopRun.status).toBe(0)
    expect(parseOrcadStopOutcome(stopRun.stdout)).toBe('stopped')
    expect(existsSync(join(versionDir, ORCAD_STOP_REQUEST_FILENAME))).toBe(true)
    expect(existsSync(join(versionDir, stagedProcName))).toBe(false)
    expect(existsSync(join(versionDir, stagedReadinessName))).toBe(false)
  })
})
