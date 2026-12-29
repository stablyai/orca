import { quoteWindowsArgumentLikeLibuv } from '@orca/process-host/windows-command-line'
import { describe, expect, it } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { buildSystemSshPortForwardArgs } from './system-ssh-forward-process'
import {
  findOrphanedOrcaSshForward,
  stopLeftoverOrcaSshForwards,
  type SshForwardProcessRow
} from './system-ssh-orphaned-forward'

const target: SshTarget = {
  id: 't',
  label: 'box',
  source: 'manual',
  host: 'box.example.com',
  port: 22,
  username: 'dev'
}

// Historical fixtures: main's exact buildSystemSshPortForwardArgs output before forward keepalives.
const PRE_KEEPALIVE_ARGS = [
  '-o',
  'BatchMode=no',
  '-o',
  'LogLevel=INFO',
  '-T',
  '-S',
  'none',
  '-N',
  '-o',
  'ExitOnForwardFailure=no',
  '-L',
  '127.0.0.1:4100:localhost:4100',
  '--',
  'dev@box.example.com'
]

const PLATFORMS: NodeJS.Platform[] = ['linux', 'darwin', 'win32']

function forwardArgs(forwardTarget: SshTarget): string[] {
  return buildSystemSshPortForwardArgs(forwardTarget, 4100, 'localhost', 4100, {
    logChannelFailures: true
  })
}

function parentlessSsh(args: readonly string[], platform: NodeJS.Platform): SshForwardProcessRow {
  const command =
    platform === 'win32'
      ? ['C:\\Windows\\System32\\OpenSSH\\ssh.exe', ...args]
          .map(quoteWindowsArgumentLikeLibuv)
          .join(' ')
      : `/usr/bin/ssh ${args.join(' ')}`
  return { pid: 4242, ppid: 1, command }
}

describe('findOrphanedOrcaSshForward', () => {
  it('recovers a forward Orca started before keepalives, but not one with other ServerAlive values', () => {
    const otherKeepAliveArgs = forwardArgs(target).map((arg) =>
      arg === 'ServerAliveInterval=15' ? 'ServerAliveInterval=60' : arg
    )
    const duplicatedPairArgs = forwardArgs(target).flatMap((arg) =>
      arg === '-T' ? ['-o', 'LogLevel=INFO', '-T'] : [arg]
    )
    for (const platform of PLATFORMS) {
      const preKeepAlive = parentlessSsh(PRE_KEEPALIVE_ARGS, platform)
      const otherKeepAlive = parentlessSsh(otherKeepAliveArgs, platform)
      const duplicatedPair = parentlessSsh(duplicatedPairArgs, platform)

      expect(findOrphanedOrcaSshForward([preKeepAlive], forwardArgs(target), platform)).toBe(
        preKeepAlive
      )
      expect(findOrphanedOrcaSshForward([otherKeepAlive], forwardArgs(target), platform)).toBeNull()
      expect(findOrphanedOrcaSshForward([duplicatedPair], forwardArgs(target), platform)).toBeNull()
    }
  })

  it('recovers a managed tunnel started before its login stopped asking for credentials', () => {
    const tunnelArgs = buildSystemSshPortForwardArgs(target, 4100, 'localhost', 4100, {
      logChannelFailures: true,
      nonInteractive: true,
      skipSecurityKeys: true
    })
    for (const platform of PLATFORMS) {
      const askingTunnel = parentlessSsh(PRE_KEEPALIVE_ARGS, platform)

      expect(findOrphanedOrcaSshForward([askingTunnel], tunnelArgs, platform)).toBe(askingTunnel)
    }
  })

  it('brackets bare IPv6 remoteHost values in -L specs without double-bracketing', () => {
    const bareIpv6 = buildSystemSshPortForwardArgs(target, 8080, '::1', 3000)
    const bracketedIpv6 = buildSystemSshPortForwardArgs(target, 8080, '[::1]', 3000)
    const ipv4 = buildSystemSshPortForwardArgs(target, 8080, '127.0.0.1', 3000)

    expect(bareIpv6).toContain('127.0.0.1:8080:[::1]:3000')
    expect(bracketedIpv6).toContain('127.0.0.1:8080:[::1]:3000')
    expect(ipv4).toContain('127.0.0.1:8080:127.0.0.1:3000')
  })
})

it('only stops intact, parentless Orca forwards whose process identity still matches', async () => {
  const prefix =
    '-o BatchMode=yes -T -S none -o ServerAliveInterval=15 -o ServerAliveCountMax=3'.split(' ')
  const suffix = '-N -o ExitOnForwardFailure=no -D 127.0.0.1:45679 -- example.invalid'.split(' ')
  const dynamic = [...prefix, ...suffix]
  const local = forwardArgs({ ...target, port: 2201, identityFile: '/keys/test' })
  for (const platform of PLATFORMS) {
    const rows: SshForwardProcessRow[] = [
      { pid: 30, ppid: 1, command: 'Orca', creationTimeMs: 3_600_100 }
    ]
    const add = (pid: number, args: string[], ppid = 1): void => {
      rows.push({ ...parentlessSsh(args, platform), pid, ppid, creationTimeMs: 100 })
    }
    if (platform === 'linux') {
      const command = '/bin/orca-provider-exec --cli-input-fd7 0 0 session stdin-end -- cli'
      rows.push({ pid: 31, ppid: 1, command })
    } else if (platform === 'darwin') {
      rows.push({ pid: 1, ppid: 0, command: '(launchd)' })
    }
    add(40, dynamic, platform === 'linux' ? 31 : 1)
    add(41, local)
    add(42, dynamic, 30)
    add(43, local, 30)
    add(44, dynamic, process.pid)
    add(45, local, process.pid)
    add(46, ['-N', '-D', '1080', 'host'])
    add(47, dynamic)
    for (const extra of [
      '-L 127.0.0.1:45678:localhost:8080',
      '-- user@example.invalid echo',
      '-R 8080:localhost:8080',
      '-D 1080',
      '-o ControlMaster=yes'
    ]) {
      add(50 + rows.length, [...prefix, ...extra.split(' '), ...suffix])
    }
    const stopped: number[] = []
    let recycled = false
    await stopLeftoverOrcaSshForwards({
      platform,
      listProcesses: async () => rows,
      readLinuxArgv: async (pid) => rows.find((row) => row.pid === pid)!.command.split(' '),
      readStartTimeMs: async (pid) => (pid === 47 && recycled ? 101 : 100),
      kill(pid, signal) {
        if (!signal) {
          throw Object.assign(new Error('process exited'), { code: 'ESRCH' })
        }
        stopped.push(pid)
        recycled = true
      }
    })
    expect(stopped).toEqual([40, 41])
  }
})
