import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { buildPlainSshTerminalArgs } from './plain-ssh-terminal-args'

const manual: SshTarget = {
  id: 't1',
  label: 'lambda',
  source: 'manual',
  host: '203.0.113.7',
  port: 2222,
  username: 'ubuntu',
  identityFile: '/home/me/.ssh/lambda key',
  jumpHost: 'bastion.example.com'
}

describe('plain SSH terminal argv', () => {
  it('passes Windows paths and option-like hosts as single argv elements, after --', () => {
    const windows: SshTarget = {
      ...manual,
      host: '-oProxyCommand=calc',
      username: '',
      identityFile: 'C:\\Users\\Me\\.ssh\\id ed25519',
      jumpHost: undefined,
      port: 22
    }
    const args = buildPlainSshTerminalArgs(windows)
    expect(args).toEqual(['-i', 'C:\\Users\\Me\\.ssh\\id ed25519', '--', '-oProxyCommand=calc'])
    expect(args.indexOf('--')).toBe(args.length - 2)
  })
})
