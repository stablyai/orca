import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { appendSshTargetDestinationArgs, buildSshArgs } from './system-ssh-args'

const baseTarget: SshTarget = {
  id: 'prod',
  label: 'prod',
  host: '10.0.0.6',
  port: 22,
  username: 'deploy',
  source: 'manual',
  configHost: 'prod'
}

describe('appendSshTargetDestinationArgs with edited host on an ssh_config alias', () => {
  it('passes -o Hostname=<edited host> before -- user@configHost when a manual target keeps configHost', () => {
    const args = buildSshArgs(baseTarget)
    const dashIndex = args.lastIndexOf('--')
    const hostnameIndex = args.indexOf('Hostname=10.0.0.6')

    expect(hostnameIndex).toBeGreaterThan(-1)
    expect(args[hostnameIndex - 1]).toBe('-o')
    expect(hostnameIndex).toBeLessThan(dashIndex)
    expect(args[dashIndex + 1]).toBe('deploy@prod')
  })

  it('escapes literal % in IPv6 zone ids when emitting Hostname override', () => {
    const args: string[] = []
    appendSshTargetDestinationArgs(args, { ...baseTarget, host: 'fe80::1%en0' })
    expect(args).toContain('Hostname=fe80::1%%en0')
  })

  it('does not override Hostname when loopbackRoute or ssh-config source is active', () => {
    const loopbackArgs: string[] = []
    appendSshTargetDestinationArgs(loopbackArgs, baseTarget, {
      loopbackRoute: { localPort: 2222, hostKeyAlias: 'prod-alias' }
    })
    expect(loopbackArgs).toContain('HostName=127.0.0.1')
    expect(loopbackArgs).not.toContain('Hostname=10.0.0.6')

    const configArgs: string[] = []
    appendSshTargetDestinationArgs(configArgs, { ...baseTarget, source: 'ssh-config' })
    expect(configArgs).not.toContain('Hostname=10.0.0.6')
  })
})
