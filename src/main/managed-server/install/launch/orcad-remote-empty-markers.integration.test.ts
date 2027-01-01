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
import { writeOrcadPidAtomicallyCommand } from '../orcad-remote-pid-marker'
import { ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME } from '../orcad-remote-host-support'
import { getRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform'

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

  it.each(['orcad.js', 'orcad-server.js'])(
    'stays UNKNOWN while a process still runs the slot %s',
    (entry) => {
      writeMarkers('')
      runSlotEntry(entry)
      expect(probe()).toBe('UNKNOWN')
    }
  )

  // Without /proc the probe lists processes with ps; if that fails too it cannot prove the slot stopped.
  it.runIf(!existsSync('/proc/self/cmdline'))(
    'stays UNKNOWN when processes cannot be listed',
    () => {
      writeMarkers('')
      expect(probe('ps() { return 127; };')).toBe('UNKNOWN')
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

  const launch = (detach: 'nohup' | 'setsid', slot: string): string => {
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
      detach
    )
  }

  // A duplicate launch while a slot process is already live must preserve its PID and readiness (#59592).
  it('a duplicate launch preserves a live incumbent PID and readiness markers', async () => {
    const command = launch(
      'nohup',
      "process.stdout.write(JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' }) + '\\n'); setTimeout(() => {}, 30000)"
    )
    const launched = Number(
      execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).trim().split('\n').pop()
    )
    try {
      await expect
        .poll(() => readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8'), {
          timeout: 10_000
        })
        .toContain('ws://127.0.0.1:6800')
      const duplicate = Number(
        execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).trim().split('\n').pop()
      )
      expect(duplicate).toBe(launched)
      expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8').trim()).toBe(
        String(launched)
      )
      expect(readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8')).toContain(
        'ws://127.0.0.1:6800'
      )
      expect(probe()).toBe('LIVE')
    } finally {
      if (Number.isInteger(launched) && launched > 0) {
        try {
          process.kill(launched, 'SIGKILL')
        } catch {}
      }
    }
  })
})
