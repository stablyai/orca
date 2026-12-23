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
import { writeOrcadPidAtomicallyCommand } from './orcad-remote-pid-marker'
import { ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME } from './orcad-remote-host-support'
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

  // A failed write must not leave the previous run's PID to be judged instead (#51342).
  it.each([
    // The nohup write runs in the launching shell, so a shell function can fail it.
    ['nohup', 'mv() { return 1; };', false],
    // The setsid write runs in the detached child; a setsid that never starts it fails it.
    ['setsid', '', true]
  ] as const)(
    'a %s launch whose PID write fails leaves no old PID',
    (detach, prefix, failSetsid) => {
      writeFileSync(join(versionDir, ORCAD_PID_FILENAME), '4242')
      const fakeBin = join(root, 'bin')
      mkdirSync(fakeBin)
      writeFileSync(join(fakeBin, 'setsid'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      const command = launch(detach, 'process.exit(0)')
      execFileSync('/bin/sh', ['-c', `${prefix} ${command} || :`], {
        stdio: 'ignore',
        env: failSetsid ? { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` } : process.env
      })
      expect(existsSync(join(versionDir, ORCAD_PID_FILENAME))).toBe(false)
    }
  )

  // nohup backgrounds the launch's whole && chain; a PID removal inside it raced this write.
  it('a nohup launch keeps the PID file that names its process', async () => {
    writeFileSync(join(versionDir, ORCAD_PID_FILENAME), '1')
    const command = launch(
      'nohup',
      "process.stdout.write(JSON.stringify({ type: 'orca_server_ready' }) + '\\n'); setTimeout(() => {}, 30000)"
    )
    const launched = Number(
      execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).trim().split('\n').pop()
    )
    try {
      // The slot prints readiness only after exec, so every launch step has run by then.
      await expect
        .poll(() => readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8'), {
          timeout: 10_000
        })
        .toContain('orca_server_ready')
      expect(readFileSync(join(versionDir, ORCAD_PID_FILENAME), 'utf8').trim()).toBe(
        String(launched)
      )
      expect(probe()).toBe('LIVE')
    } finally {
      // Number('') is 0, and kill(0) would signal this test's whole process group.
      if (Number.isInteger(launched) && launched > 0) {
        try {
          process.kill(launched, 'SIGKILL')
        } catch {}
      }
    }
  })

  // A slot that never claims the setting would pass it on to every user shell.
  it.each([
    [
      'a slot that claims it',
      'ORCA_HOST_MALLOC_TUNABLES',
      undefined,
      'glibc.malloc.mmap_threshold=16384'
    ],
    ['an older slot', 'no claim', undefined, ''],
    ['a host with its own value', 'ORCA_HOST_MALLOC_TUNABLES', 'glibc.malloc.perturb=1', ''],
    ['a host that opted out', 'ORCA_HOST_MALLOC_TUNABLES', '', '']
  ])('a nohup launch sets host malloc tunables only for %s', async (_kind, daemon, own, marker) => {
    writeFileSync(join(versionDir, 'daemon-entry.js'), daemon)
    const command = launch(
      'nohup',
      "const { GLIBC_TUNABLES: g = '', ORCA_HOST_MALLOC_TUNABLES: m = '' } = process.env; console.log(`${g}|${m}|end`)"
    )
    const { GLIBC_TUNABLES: _inherited, ...env } = process.env
    execFileSync('/bin/sh', ['-c', command], {
      stdio: 'ignore',
      env: own !== undefined ? { ...env, GLIBC_TUNABLES: own } : env
    })
    await expect
      .poll(() => readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8').trim(), {
        timeout: 10_000
      })
      .toBe(`${own || marker}|${marker}|end`)
  })

  it.each([
    ['64 KB pages', 'echo 65536'],
    ['an unknown page size', 'exit 1']
  ])('a nohup launch leaves malloc alone on a host with %s', async (_kind, getconf) => {
    writeFileSync(join(versionDir, 'daemon-entry.js'), 'ORCA_HOST_MALLOC_TUNABLES')
    const bin = join(versionDir, 'stub-bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'getconf'), `#!/bin/sh\n${getconf}\n`, { mode: 0o755 })
    const command = launch('nohup', "console.log(`${process.env.GLIBC_TUNABLES ?? 'unset'}|end`)")
    const { GLIBC_TUNABLES: _inherited, ...env } = process.env
    execFileSync('/bin/sh', ['-c', command], {
      stdio: 'ignore',
      env: { ...env, PATH: `${bin}:${env.PATH}` }
    })
    await expect
      .poll(() => readFileSync(join(versionDir, ORCAD_READINESS_FILENAME), 'utf8').trim(), {
        timeout: 10_000
      })
      .toBe('unset|end')
  })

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
