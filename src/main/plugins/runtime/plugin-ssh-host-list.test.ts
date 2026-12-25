import { describe, expect, it } from 'vitest'
import { pluginSshHostName } from './plugin-ssh-host-list'

const named = (label: string) =>
  pluginSshHostName({
    id: 'ssh-1700000000000-ab12',
    label,
    host: 'Build01',
    username: 'deployer',
    jumpHost: 'me@bastion:22,ssh://gate.corp.example'
  })

describe('the SSH host names plugins see', () => {
  it.each([
    'neil@build01',
    'build01:2222',
    'BUILD01',
    'My build01 box',
    'via gate.corp.example',
    'bastion',
    'Deployer',
    'deployer-prod',
    'box of me',
    'prod.example.com',
    '10.0.0.5',
    '[fe80::1]:22',
    '2001:db8::1',
    '  '
  ])('never gives the address or user in %j', (label) => {
    expect(named(label)).toBe('SSH host ab12')
  })

  it('keeps a name a person gave', () => {
    expect(named(' GPU box (Berlin) ')).toBe('GPU box (Berlin)')
    expect(named('home redeployer')).toBe('home redeployer')
  })
})
