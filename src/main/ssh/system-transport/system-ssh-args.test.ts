import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { buildForwardProcessSshArgs, buildSshArgs } from './system-ssh-args'

function unclaimedAlias(host: string): SshTarget {
  return {
    id: 't1',
    label: 'lab',
    source: 'ssh-config',
    configHost: 'lab',
    host,
    port: 22,
    username: ''
  }
}

function hostnameOverride(target: SshTarget): string | undefined {
  const args = buildSshArgs(target, { aliasClaimedByConfig: false, disableControlMaster: true })
  return args.find((arg) => arg.startsWith('Hostname='))
}

describe('unclaimed alias Hostname override', () => {
  it('escapes a literal % so ssh does not read an IPv6 zone as a token', () => {
    expect(hostnameOverride(unclaimedAlias('fe80::1%en0'))).toBe('Hostname=fe80::1%%en0')
  })

  it('keeps %h and %% stored unexpanded by older imports', () => {
    expect(hostnameOverride(unclaimedAlias('%h.corp.example.com'))).toBe(
      'Hostname=%h.corp.example.com'
    )
    expect(hostnameOverride(unclaimedAlias('100%%.example.com'))).toBe('Hostname=100%%.example.com')
  })
})

describe('server-alive probes', () => {
  const target: SshTarget = {
    id: 't2',
    label: 'box',
    source: 'manual',
    host: 'box.example.com',
    port: 22,
    username: 'dev'
  }

  it('run from forward processes', () => {
    expect(buildForwardProcessSshArgs(target).join(' ')).toContain(
      '-S none -o ServerAliveInterval=15 -o ServerAliveCountMax=3'
    )
  })
})
