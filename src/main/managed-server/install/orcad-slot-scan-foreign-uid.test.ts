// The slot scan tells a server another user runs (a lasting refusal) from an inconclusive scan.
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  posixSlotLaunchGuardCommands,
  posixSlotLivePidShellFunction
} from './orcad-remote-pid-marker'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

function pidStateDefinition(): string {
  const commands = posixSlotLaunchGuardCommands({
    host: getRemoteHostPlatform('linux-x64'),
    lockPath: '/x/launch.lock',
    pidFile: '/x/pid',
    readinessFile: '/x/ready',
    slotBootTag: 'tag',
    crossNsProbe: 'echo UNKNOWN',
    launcher: '',
    server: '',
    standalone: ''
  }).join(' ')
  expect(commands).toContain(
    'case "$orcad_scan_st" in 2) orcad_guard_abort S1 ;; 3) orcad_guard_abort S2 ;; esac;'
  )
  const definition = /orcad_pid_state\(\) \{.*?return 0; \};/u.exec(commands)?.[0]
  expect(definition).toBeDefined()
  return definition!
}

/** `orcad_slot_live_pid`'s status when `ps` lists one matching server and `kill -0` on it says `killSays`. */
function scanStatus(killSays: string | null): number {
  // The scan skips the shell and its parent. Keep the fake server above signed pid_t.
  const serverPid = '2147483648'
  const kill =
    killSays === null
      ? `kill() { [ "$2" = ${serverPid} ] && return 0; command kill "$@"; }; `
      : `kill() { if [ "$2" = ${serverPid} ]; then echo "kill: (${serverPid}) - ${killSays}" >&2; return 1; fi; command kill "$@"; }; `
  const shims = `ps() { case "$*" in *-A*) printf "${serverPid} 1 node /x/orcad.js --json\\n" ;; *) command ps "$@" ;; esac; }; orcad_matches_args() { case "$1" in *orcad.js*) return 0 ;; esac; return 1; }; ${kill}`
  const script = `${shims}${pidStateDefinition()} ${posixSlotLivePidShellFunction()} orcad_slot_live_pid`
  return spawnSync('/bin/sh', ['-c', script]).status ?? -1
}

describeOnPosix('slot scan for a running server of this version', () => {
  it('reports a server another user runs (kill -0 refused) apart from an inconclusive scan', () => {
    expect(scanStatus('Operation not permitted')).toBe(3)
  })

  it('still finds our own live server and ignores one that exited', () => {
    expect(scanStatus(null)).toBe(0)
    expect(scanStatus('No such process')).toBe(1)
  })
})
