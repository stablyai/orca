// Run the guard's orcad.lock liveness check in /bin/sh against a fake /proc (WSL terminate keeps the boot id).
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodRecursivelyReadable(root)
    rmSync(root, { recursive: true, force: true })
  }
})

function chmodRecursivelyReadable(root: string): void {
  spawnSync('chmod', ['-R', 'u+rwx', root])
}

type FakeProcess = {
  /** PID-namespace link target's bracketed inode, e.g. `[222]`. */
  ns: string
  comm?: string
  argv0?: string
  /** NSpid values; more than one means nested below the /proc mount's namespace. */
  nspid?: string
  /** Its namespace link cannot be read. */
  unreadable?: boolean
}

type Scenario = {
  wsl: boolean
  processes: Record<string, FakeProcess>
  /** This shell's own NSpid line. */
  selfNspid?: string
  lock: Record<string, unknown>
  bootId?: string
}

const WSL_INIT = { ns: '[222]', comm: 'SessionLeader', argv0: '/init', nspid: '9' }

/** Exit status of `orcad_inst_lock_dead`: 0 dead, 1 not provably dead. */
function lockDead(scenario: Scenario): number {
  const root = mkdtempSync(join(tmpdir(), 'orcad-ns-'))
  roots.push(root)
  const proc = join(root, 'proc')
  mkdirSync(join(proc, 'sys/kernel/random'), { recursive: true })
  writeFileSync(join(proc, 'sys/kernel/random/boot_id'), `${scenario.bootId ?? 'boot-a'}\n`)
  if (scenario.wsl) {
    mkdirSync(join(proc, 'sys/fs/binfmt_misc'), { recursive: true })
    writeFileSync(join(proc, 'sys/fs/binfmt_misc/WSLInterop'), 'enabled\n')
  }
  mkdirSync(join(proc, 'self'))
  writeFileSync(join(proc, 'self/status'), `Name:\tsh\nNSpid:\t${scenario.selfNspid ?? '700'}\n`)
  for (const [pid, fake] of Object.entries(scenario.processes)) {
    mkdirSync(join(proc, pid, 'ns'), { recursive: true })
    symlinkSync(`pid:${fake.ns}`, join(proc, pid, 'ns/pid'))
    writeFileSync(join(proc, pid, 'comm'), `${fake.comm ?? 'node'}\n`)
    writeFileSync(join(proc, pid, 'cmdline'), `${fake.argv0 ?? 'node'}\0arg\0`)
    writeFileSync(join(proc, pid, 'status'), `Name:\tx\nNSpid:\t${fake.nspid ?? pid}\n`)
    if (fake.unreadable) {
      chmodSync(join(proc, pid, 'ns'), 0o000)
    }
  }
  const lockPath = join(root, 'orcad.lock')
  writeFileSync(lockPath, JSON.stringify({ pid: 4242, ...scenario.lock }))
  const commands = posixSlotLaunchGuardCommands({
    host: getRemoteHostPlatform('linux-x64'),
    lockPath: join(root, 'launch.lock'),
    pidFile: join(root, 'pid'),
    readinessFile: join(root, 'ready'),
    slotBootTag: 'tag',
    crossNsProbe: 'echo UNKNOWN',
    launcher: '',
    server: '',
    standalone: ''
  })
  const pick = (marker: string): string => {
    const found = commands.find((command) => command.includes(marker))
    expect(found).toBeDefined()
    return found!
  }
  // Only function definitions: the guard's own steps would take locks and launch.
  const definitions = [
    pick('orcad_jstr() {'),
    pick('orcad_pns_ended() {'),
    pick('orcad_inst_lock_dead() {'),
    pick('orcad_pid_state() {')
  ]
    .join(' ')
    .replaceAll('/proc/', `${proc}/`)
  const script =
    `orcad_inst_lock=${JSON.stringify(lockPath)}; orcad_lmid=machine-a; orcad_bt=; orcad_lnode=$(uname -n); ` +
    `orcad_pns='[222]'; ${definitions} orcad_inst_lock_dead`
  return spawnSync('/bin/sh', ['-c', script], { env: { PATH: process.env.PATH } }).status ?? -1
}

describeOnPosix('orcad.lock from another PID namespace on the same boot', () => {
  const restartedDistro: Scenario = {
    wsl: true,
    processes: { '9': WSL_INIT, '57': { ns: '[222]' } },
    lock: { bootId: 'boot-a', linuxPidNs: '[111]', machineIdentity: 'machine-a' }
  }

  it('is dead on a WSL guest, judged from the top-level namespace, when no process is in it', () => {
    expect(lockDead(restartedDistro)).toBe(0)
  })

  it('stays live while a process here (a child namespace) is in its namespace', () => {
    expect(
      lockDead({ ...restartedDistro, processes: { '9': WSL_INIT, '900': { ns: '[111]' } } })
    ).toBe(1)
  })

  const unverifiable: [string, Partial<Scenario>][] = [
    ['off WSL, where the holder may be in a namespace this one cannot see', { wsl: false }],
    ['from a nested launcher that cannot see WSL /init', { processes: { '57': { ns: '[222]' } } }],
    [
      'when the visible /init is nested below the /proc namespace',
      { processes: { '9': { ...WSL_INIT, nspid: '9\t1' }, '57': { ns: '[222]' } } }
    ],
    ['when this shell is nested below the /proc namespace', { selfNspid: '700\t3' }],
    [
      'when a process named like a session is not WSL /init',
      { processes: { '9': { ...WSL_INIT, argv0: '/usr/bin/fake' }, '57': { ns: '[222]' } } }
    ],
    [
      'when this /proc does not show our own namespace',
      { processes: { '9': { ...WSL_INIT, ns: '[444]' } } }
    ],
    [
      'when one of our namespace links cannot be read',
      {
        processes: { '9': WSL_INIT, '57': { ns: '[222]' }, '58': { ns: '[333]', unreadable: true } }
      }
    ],
    [
      'when the lock does not prove it is from this boot',
      { lock: { linuxPidNs: '[111]', machineIdentity: 'machine-a' } }
    ],
    ['when the lock names no machine', { lock: { bootId: 'boot-a', linuxPidNs: '[111]' } }]
  ]
  it.each(unverifiable)('stays unverifiable %s', (_why, change) => {
    expect(lockDead({ ...restartedDistro, ...change })).toBe(1)
  })

  it('is dead from an earlier boot whatever its namespace', () => {
    expect(lockDead({ ...restartedDistro, wsl: false, bootId: 'boot-b' })).toBe(0)
  })
})
