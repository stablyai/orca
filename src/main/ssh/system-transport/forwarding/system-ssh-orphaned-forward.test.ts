import { quoteWindowsArgumentLikeLibuv } from '@orca/process-host/windows-command-line'
import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { buildSystemSshPortForwardArgs } from './system-ssh-forward-process'
import {
  findOrphanedOrcaSshForward,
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
