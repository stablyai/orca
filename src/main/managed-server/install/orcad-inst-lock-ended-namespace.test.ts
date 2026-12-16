// Run the guard's orcad.lock liveness check in /bin/sh against a fake /proc (WSL terminate keeps the boot id).
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

type Scenario = {
  wsl: boolean
  /** PID-namespace links visible in this fake /proc, by pid. */
  namespaces: Record<string, string>
  lock: Record<string, unknown>
  bootId?: string
}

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
  for (const [pid, namespace] of Object.entries(scenario.namespaces)) {
    mkdirSync(join(proc, pid, 'ns'), { recursive: true })
    symlinkSync(`pid:${namespace}`, join(proc, pid, 'ns/pid'))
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
    `orcad_inst_lock=${JSON.stringify(lockPath)}; orcad_lmid=; orcad_bt=; orcad_lnode=$(uname -n); ` +
    `orcad_pns='[222]'; ${definitions} orcad_inst_lock_dead`
  return spawnSync('/bin/sh', ['-c', script], { env: { PATH: process.env.PATH } }).status ?? -1
}

describeOnPosix('orcad.lock from another PID namespace on the same boot', () => {
  const restartedDistro = {
    wsl: true,
    namespaces: { '1': '[222]', '57': '[222]' },
    lock: { bootId: 'boot-a', linuxPidNs: '[111]' }
  }

  it('is dead on a WSL guest when no process here is in its namespace', () => {
    expect(lockDead(restartedDistro)).toBe(0)
  })

  it('stays live while a process here (a child namespace) is in its namespace', () => {
    expect(lockDead({ ...restartedDistro, namespaces: { '1': '[222]', '900': '[111]' } })).toBe(1)
  })

  it('stays unverifiable off WSL, where the holder may be in a namespace this one cannot see', () => {
    expect(lockDead({ ...restartedDistro, wsl: false })).toBe(1)
  })

  it('stays unverifiable when this /proc does not even show our own namespace', () => {
    expect(lockDead({ ...restartedDistro, namespaces: {} })).toBe(1)
  })

  it('stays unverifiable when the lock does not prove it is from this boot', () => {
    expect(lockDead({ ...restartedDistro, lock: { linuxPidNs: '[111]' } })).toBe(1)
  })

  it('is dead from an earlier boot whatever its namespace', () => {
    expect(lockDead({ ...restartedDistro, wsl: false, bootId: 'boot-b' })).toBe(0)
  })
})
