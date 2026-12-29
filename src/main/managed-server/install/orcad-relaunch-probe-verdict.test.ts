// Run the guard's relaunch verdict for a slot marked by another boot or PID namespace in /bin/sh.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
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

type Verdict = {
  probe: string
  /** orcad.lock contents; absent when undefined. */
  lock?: Record<string, unknown>
  youngLock?: boolean
  lockHolderDead?: boolean
  owned?: boolean
  dataRootLocal?: boolean
  lockLocal?: boolean
  os?: 'linux-x64' | 'darwin-arm64'
  /** This machine's ID; the lock's is in `lock`. */
  machineId?: string
  /** Seconds since the lock's last heartbeat by the file server's clock, and from acquiring to that heartbeat. */
  silentFor?: number
  beatAfter?: number
  fuse?: boolean
  /** Replaces `stat`, e.g. to make the lock's mtime unreadable. */
  stat?: string
}

const TAKEN_AT_SECONDS = 1_767_225_600 // 2026-01-01T00:00:00Z
const LONG_AGO_SECONDS = 1_000_000_000
const FAR_FUTURE_SECONDS = 4_000_000_000
const NAMED_LOCK = { pid: 4242, linuxPidNs: '[111]', bootId: 'boot-a' }

const GUARD_ARGS = {
  lockPath: '/x/launch.lock',
  pidFile: '/x/pid',
  readinessFile: '/x/ready',
  slotBootTag: 'tag',
  crossNsProbe: 'echo UNKNOWN',
  launcher: '',
  server: '',
  standalone: ''
}

function guardCommands(os: Verdict['os']): string[] {
  return posixSlotLaunchGuardCommands({
    ...GUARD_ARGS,
    host: getRemoteHostPlatform(os ?? 'linux-x64')
  })
}

/** The guard's own `case "$orcad_ns_probe"` text, so a dropped arm fails here. */
function probeCase(commands: string[]): string {
  const command = commands.find((c) => c.includes('case "$orcad_ns_probe" in'))
  expect(command).toBeDefined()
  const start = command!.indexOf('case "$orcad_ns_probe" in')
  const end = command!.indexOf('esac; fi;', command!.lastIndexOf(' CLEAN) ')) + 'esac;'.length
  return command!.slice(start, end)
}

function jstrDefinition(commands: string[]): string {
  const definition = /orcad_jstr\(\) \{.*?head -n 1; \};/u.exec(commands.join(' '))?.[0]
  expect(definition).toBeDefined()
  return definition!
}

// BSD stat spells `-c %Y` as `-f %m`.
const STAT_SHIM =
  'stat() { if [ "$1" = -c ] && ! command stat -c %Y / >/dev/null 2>&1; then command stat -f %m "$3"; else command stat "$@"; fi; }; '

/** 1 when the guard would treat the marked slot as provably ownerless. */
function relaunchAllowed(verdict: Verdict): string {
  const root = mkdtempSync(join(tmpdir(), 'orcad-verdict-'))
  roots.push(root)
  const lockPath = join(root, 'orcad.lock')
  if (verdict.lock) {
    writeFileSync(lockPath, JSON.stringify(verdict.lock))
    // A far-future mtime stands for a lock written moments ago; the guard compares it with `date +%s`.
    const at = verdict.youngLock ? FAR_FUTURE_SECONDS : LONG_AGO_SECONDS
    utimesSync(lockPath, at, at)
  }
  const commands = guardCommands(verdict.os)
  const define = (name: string): string => {
    const definition = commands.find((command) => command.includes(`${name}() {`))
    expect(definition).toBeDefined()
    return definition!.replaceAll('/proc/sys/kernel/random/boot_id', join(root, 'boot_id'))
  }
  writeFileSync(join(root, 'boot_id'), 'boot-now\n')
  const beat = TAKEN_AT_SECONDS + (verdict.beatAfter ?? 3_600)
  const sharedDisk =
    // The lock's times, and those of the file the guard writes to read the server's clock.
    `stat() { case "$*" in "-f -c %t "*) echo ${verdict.fuse ? '65735546' : '6969'} ;; "-c %Y "*) echo ${beat} ;; ` +
    `*orcad.lock) echo ${beat + 7_000} ;; *) echo ${beat + 7_000 + (verdict.silentFor ?? 3_600)} ;; esac; }; ` +
    'date() { if [ "$2" = -d ] && ! command date -u -d @0 >/dev/null 2>&1; then command date -u -r "${3#@}" "$4"; else command date "$@"; fi; }; '
  const script =
    `orcad_lmid=${verdict.machineId ?? ''}; orcad_pns='[222]'; orcad_lnode=box; orcad_data_boot=${JSON.stringify(join(root, 'boot-marker'))}; ` +
    `orcad_ns_probe=${verdict.probe}; orcad_is_local_fs=${verdict.dataRootLocal === false ? 0 : 1}; ` +
    `orcad_data_root_owned=${verdict.owned === false ? 0 : 1}; orcad_inst_lock=${JSON.stringify(lockPath)}; orcad_local_reboot=0; ` +
    `orcad_path_is_local() { return ${verdict.lockLocal === false ? 1 : 0}; }; orcad_rfile_ready() { return 1; }; ` +
    `orcad_inst_lock_dead() { return ${verdict.lockHolderDead === false ? 1 : 0}; }; ` +
    `${verdict.stat ?? (verdict.lockLocal === false ? sharedDisk : STAT_SHIM)}${jstrDefinition(commands)} ` +
    `${define('orcad_lock_here')} ${define('orcad_since_lock')} ${probeCase(commands)} printf "%s" "$orcad_local_reboot"`
  const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  return result.stdout
}

describeOnPosix('relaunch after an interrupted start in another boot or PID namespace', () => {
  it.each(['MISSING_SOCK', 'BAD_META', 'REFUSED'])(
    'relaunches when %s and the orcad.lock holder is proven dead',
    (probe) => {
      expect(relaunchAllowed({ probe, lock: NAMED_LOCK })).toBe('1')
    }
  )

  it.each(['MISSING_SOCK', 'BAD_META', 'REFUSED'])(
    'stays blocked when %s and the orcad.lock holder may be live',
    (probe) => {
      expect(relaunchAllowed({ probe, lock: NAMED_LOCK, lockHolderDead: false })).toBe('0')
    }
  )

  it('waits out a lock young enough to be a live orcad still starting', () => {
    expect(relaunchAllowed({ probe: 'BAD_META', lock: NAMED_LOCK, youngLock: true })).toBe('0')
    expect(relaunchAllowed({ probe: 'MISSING_SOCK', lock: NAMED_LOCK, youngLock: true })).toBe('1')
  })
})

describeOnPosix('relaunch on a disk other computers may share (NFS, SMB, an unknown type)', () => {
  // Written by this host before a power cut: same machine ID and name, another boot.
  const powerCut = {
    probe: 'REFUSED',
    dataRootLocal: false,
    lockLocal: false,
    machineId: 'machine-a',
    lock: {
      pid: 4242,
      machineIdentity: 'machine-a',
      host: 'box',
      bootId: 'boot-before',
      linuxPidNs: '[111]',
      acquiredAt: '2026-01-01T00:00:00.000Z'
    }
  }
  const lock = (change: Record<string, unknown>) => ({ lock: { ...powerCut.lock, ...change } })

  it.each(['REFUSED', 'MISSING_SOCK'])('relaunches after a power cut when %s', (probe) => {
    expect(relaunchAllowed({ ...powerCut, probe })).toBe('1')
  })

  it('judges the PID itself when the lock is from this very boot and PID namespace', () => {
    const update = { ...powerCut, ...lock({ bootId: 'boot-now', linuxPidNs: '[222]' }) }
    expect(relaunchAllowed({ ...update, silentFor: 0 })).toBe('1')
    expect(relaunchAllowed({ ...update, silentFor: 0, lockHolderDead: false })).toBe('0')
  })

  const mayBeLive: [string, Partial<Verdict>][] = [
    ['another computer of a cluster wrote it', lock({ machineIdentity: 'machine-b' })],
    ['a clone with this machine ID and name still beats', { silentFor: 240 }],
    ['a clone with this machine ID has another name', lock({ host: 'box-2' })],
    ['its server never beat, as before heartbeats existed', { beatAfter: 0 }],
    ['the disk does not say when the server last beat', { fuse: true }],
    ['a sibling container wrote it, on the boot ID of the same host', lock({ bootId: 'boot-now' })],
    ['this machine has no ID', { machineId: '' }],
    ['the lock names no machine', lock({ machineIdentity: undefined })],
    ['neither names a machine', { machineId: '', ...lock({ machineIdentity: undefined }) }],
    ['the lock names no boot', lock({ bootId: undefined })],
    ['the server still answers', { probe: 'BUSY' }],
    ['the slot was last launched for another data folder or machine', { owned: false }]
  ]
  it.each(mayBeLive)('stays blocked when %s', (_why, change) => {
    expect(relaunchAllowed({ ...powerCut, ...change })).toBe('0')
  })
})
