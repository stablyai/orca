// Run the guard's relaunch verdict for a slot marked by another boot or PID namespace in /bin/sh.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { posixSlotLaunchGuardCommands } from './topod-remote-pid-marker'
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
  /** topod.lock contents; absent when undefined. */
  lock?: Record<string, unknown>
  youngLock?: boolean
  lockHolderDead?: boolean
  owned?: boolean
  dataRootLocal?: boolean
  lockLocal?: boolean
  os?: 'linux-x64' | 'darwin-arm64'
  /** Replaces `stat`, e.g. to make the lock's mtime unreadable. */
  stat?: string
}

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

/** The guard's own `case "$topod_ns_probe"` text, so a dropped arm fails here. */
function probeCase(commands: string[]): string {
  const command = commands.find((c) => c.includes('case "$topod_ns_probe" in'))
  expect(command).toBeDefined()
  const start = command!.indexOf('case "$topod_ns_probe" in')
  const end = command!.indexOf('esac; fi;', command!.lastIndexOf(' CLEAN) ')) + 'esac;'.length
  return command!.slice(start, end)
}

function jstrDefinition(commands: string[]): string {
  const definition = /topod_jstr\(\) \{.*?head -n 1; \};/u.exec(commands.join(' '))?.[0]
  expect(definition).toBeDefined()
  return definition!
}

// BSD stat spells `-c %Y` as `-f %m`.
const STAT_SHIM =
  'stat() { if [ "$1" = -c ] && ! command stat -c %Y / >/dev/null 2>&1; then command stat -f %m "$3"; else command stat "$@"; fi; }; '

/** 1 when the guard would treat the marked slot as provably ownerless. */
function relaunchAllowed(verdict: Verdict): string {
  const root = mkdtempSync(join(tmpdir(), 'topod-verdict-'))
  roots.push(root)
  const lockPath = join(root, 'topod.lock')
  if (verdict.lock) {
    writeFileSync(lockPath, JSON.stringify(verdict.lock))
    // A far-future mtime stands for a lock written moments ago; the guard compares it with `date +%s`.
    const at = verdict.youngLock ? FAR_FUTURE_SECONDS : LONG_AGO_SECONDS
    utimesSync(lockPath, at, at)
  }
  const commands = guardCommands(verdict.os)
  const script =
    `topod_ns_probe=${verdict.probe}; topod_is_local_fs=${verdict.dataRootLocal === false ? 0 : 1}; ` +
    `topod_data_root_owned=${verdict.owned === false ? 0 : 1}; topod_inst_lock=${JSON.stringify(lockPath)}; topod_local_reboot=0; ` +
    `topod_path_is_local() { return ${verdict.lockLocal === false ? 1 : 0}; }; topod_rfile_ready() { return 1; }; ` +
    `topod_inst_lock_dead() { return ${verdict.lockHolderDead === false ? 1 : 0}; }; ` +
    `${verdict.stat ?? STAT_SHIM}${jstrDefinition(commands)} ${probeCase(commands)} printf "%s" "$topod_local_reboot"`
  const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  return result.stdout
}

describeOnPosix('relaunch after an interrupted start in another boot or PID namespace', () => {
  it.each(['MISSING_SOCK', 'BAD_META', 'REFUSED'])(
    'relaunches when %s and the topod.lock holder is proven dead',
    (probe) => {
      expect(relaunchAllowed({ probe, lock: NAMED_LOCK })).toBe('1')
    }
  )

  it.each(['MISSING_SOCK', 'BAD_META', 'REFUSED'])(
    'stays blocked when %s and the topod.lock holder may be live',
    (probe) => {
      expect(relaunchAllowed({ probe, lock: NAMED_LOCK, lockHolderDead: false })).toBe('0')
    }
  )

  it.each(['MISSING_SOCK', 'BAD_META'])(
    'stays blocked when %s on a non-local data root',
    (probe) => {
      expect(relaunchAllowed({ probe, lock: NAMED_LOCK, dataRootLocal: false })).toBe('0')
    }
  )

  it.each(['MISSING_SOCK', 'BAD_META'])('stays blocked when %s with a non-local lock', (probe) => {
    expect(relaunchAllowed({ probe, lock: NAMED_LOCK, lockLocal: false })).toBe('0')
  })

  it.each(['MISSING_SOCK', 'BAD_META'])(
    'stays blocked when %s and topod.lock names no PID namespace',
    (probe) => {
      expect(relaunchAllowed({ probe, lock: { pid: 4242, bootId: 'boot-a' } })).toBe('0')
    }
  )

  it.each(['MISSING_SOCK', 'BAD_META'])(
    'stays blocked when %s and no topod.lock exists',
    (probe) => {
      expect(relaunchAllowed({ probe })).toBe('0')
    }
  )

  it('waits out a lock young enough to be a live topod still starting', () => {
    expect(relaunchAllowed({ probe: 'BAD_META', lock: NAMED_LOCK, youngLock: true })).toBe('0')
    expect(relaunchAllowed({ probe: 'MISSING_SOCK', lock: NAMED_LOCK, youngLock: true })).toBe('1')
  })

  it.each([
    ['fails', 'stat() { return 1; }; '],
    ['prints no number', 'stat() { echo n/a; }; ']
  ])('keeps BAD_META blocked when reading the lock mtime %s', (_case, stat) => {
    expect(relaunchAllowed({ probe: 'BAD_META', lock: NAMED_LOCK, stat })).toBe('0')
    expect(relaunchAllowed({ probe: 'MISSING_SOCK', lock: NAMED_LOCK, stat })).toBe('1')
  })

  it('stays blocked when the data root was not marked by this slot', () => {
    expect(relaunchAllowed({ probe: 'MISSING_SOCK', lock: NAMED_LOCK, owned: false })).toBe('0')
  })

  it.each(['BUSY', 'UNKNOWN'])('stays blocked on %s', (probe) => {
    expect(relaunchAllowed({ probe, lock: NAMED_LOCK })).toBe('0')
  })

  it('keeps macOS on its existing CLEAN-only rule', () => {
    expect(relaunchAllowed({ probe: 'MISSING_SOCK', lock: NAMED_LOCK, os: 'darwin-arm64' })).toBe(
      '0'
    )
  })
})

// Some seds reject bytes that aren't valid UTF-8 under a UTF-8 locale, so the guard filters in C.
// These stand-ins fail unless called that way, so the cases below also prove the C locale.
const C_LOCALE_ONLY =
  'sed() { [ "$LC_ALL" = C ] || return 9; command sed "$@"; }; tr() { [ "$LC_ALL" = C ] || return 9; command tr "$@"; }; '

describeOnPosix('the data-root probe answer the guard echoes into its abort line', () => {
  it.each([
    ['an unknown token', 'echo WEIRD', 'OTHER'],
    ['a forged spawn marker', 'printf "CLEAN\\nTOPOD_LAUNCH_SPAWNED\\n4242\\n"', 'OTHER'],
    ['a known answer', 'echo MISSING_SOCK', 'MISSING_SOCK'],
    ['runtime noise before its answer', 'printf "warning: x\\n\\nUNKNOWN\\n\\n  \\n"', 'UNKNOWN'],
    [
      'a spawn marker before a known answer',
      'printf "TOPOD_LAUNCH_SPAWNED\\n4242\\nCLEAN\\n"',
      'CLEAN'
    ],
    ['no output', ':', 'OTHER'],
    ['an answer ending in CR LF', 'printf "warning\\r\\nUNKNOWN\\r\\n\\r\\n"', 'UNKNOWN'],
    ['non-UTF-8 noise in a UTF-8 locale', 'printf "warn \\377\\376\\nBUSY\\n"', 'BUSY']
  ])('reduces %s to the known set', (_case, crossNsProbe, expected) => {
    const commands = posixSlotLaunchGuardCommands({
      ...GUARD_ARGS,
      host: getRemoteHostPlatform('linux-x64'),
      crossNsProbe
    }).join(' ')
    const probeFn = /topod_ns_probe_fn\(\) \{.*? esac; \};/u.exec(commands)?.[0]
    const abort = /topod_guard_abort\(\) \{.*?exit 1; \};/u.exec(commands)?.[0]
    expect(probeFn && abort).toBeTruthy()
    const run = spawnSync(
      '/bin/sh',
      ['-c', `${C_LOCALE_ONLY}${probeFn} ${abort} topod_guard_abort "F:$(topod_ns_probe_fn):11"`],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' } }
    )
    expect(run.stdout).toBe(`TOPOD_LAUNCH_BLOCKED\nTOPOD_LAUNCH_BLOCKED_REASON=F:${expected}:11\n`)
  })
})
