// Run the guard's relaunch verdict for a slot marked by another boot or PID namespace in /bin/sh.
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

type Verdict = {
  probe: string
  lockExists: boolean
  lockHolderDead: boolean
  owned?: boolean
  os?: 'linux-x64' | 'darwin-arm64'
}

/** The guard's own `case "$orcad_ns_probe"` text, so a dropped arm fails here. */
function probeCase(os: Verdict['os']): string {
  const commands = posixSlotLaunchGuardCommands({
    host: getRemoteHostPlatform(os ?? 'linux-x64'),
    lockPath: '/x/launch.lock',
    pidFile: '/x/pid',
    readinessFile: '/x/ready',
    slotBootTag: 'tag',
    crossNsProbe: 'echo UNKNOWN',
    launcher: '',
    server: '',
    standalone: ''
  })
  const command = commands.find((c) => c.includes('case "$orcad_ns_probe" in'))
  expect(command).toBeDefined()
  const start = command!.indexOf('case "$orcad_ns_probe" in')
  const end = command!.indexOf('esac; fi;', command!.lastIndexOf(' CLEAN) ')) + 'esac;'.length
  return command!.slice(start, end)
}

/** 1 when the guard would treat the marked slot as provably ownerless. */
function relaunchAllowed(verdict: Verdict): string {
  const script =
    `orcad_ns_probe=${verdict.probe}; orcad_is_local_fs=1; orcad_data_root_owned=${verdict.owned === false ? 0 : 1}; ` +
    `orcad_inst_lock=${verdict.lockExists ? '/' : '/nonexistent-orcad-lock'}; orcad_local_reboot=0; ` +
    'orcad_path_is_local() { return 0; }; orcad_rfile_ready() { return 1; }; ' +
    `orcad_inst_lock_dead() { return ${verdict.lockHolderDead ? 0 : 1}; }; ` +
    `${probeCase(verdict.os)} printf "%s" "$orcad_local_reboot"`
  const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  return result.stdout
}

describeOnPosix('relaunch after an interrupted start in another boot or PID namespace', () => {
  it.each(['MISSING_SOCK', 'BAD_META', 'REFUSED'])(
    'relaunches when %s and the orcad.lock holder is proven dead',
    (probe) => {
      expect(relaunchAllowed({ probe, lockExists: true, lockHolderDead: true })).toBe('1')
    }
  )

  it.each(['MISSING_SOCK', 'BAD_META', 'REFUSED'])(
    'stays blocked when %s and the orcad.lock holder may be live',
    (probe) => {
      expect(relaunchAllowed({ probe, lockExists: true, lockHolderDead: false })).toBe('0')
    }
  )

  it('needs an orcad.lock to prove dead when the endpoint metadata is missing or stale', () => {
    expect(relaunchAllowed({ probe: 'BAD_META', lockExists: false, lockHolderDead: true })).toBe(
      '0'
    )
  })

  it('stays blocked when the data root was not marked by this slot', () => {
    expect(
      relaunchAllowed({
        probe: 'MISSING_SOCK',
        lockExists: true,
        lockHolderDead: true,
        owned: false
      })
    ).toBe('0')
  })

  it.each(['BUSY', 'UNKNOWN'])('stays blocked on %s', (probe) => {
    expect(relaunchAllowed({ probe, lockExists: true, lockHolderDead: true })).toBe('0')
  })

  it('keeps macOS on its existing CLEAN-only rule', () => {
    expect(
      relaunchAllowed({
        probe: 'MISSING_SOCK',
        lockExists: true,
        lockHolderDead: true,
        os: 'darwin-arm64'
      })
    ).toBe('0')
  })
})
