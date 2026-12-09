import { describe, expect, it } from 'vitest'
import { sshRouteKey, type SshRoute } from './ssh-target-identity'

function routeWith(command: string): SshRoute {
  return {
    alias: 'my-alias',
    host: 'example.test',
    port: 22,
    username: 'bob',
    proxy: { kind: 'proxy-command', command }
  }
}

describe('sshRouteKey', () => {
  it.each([
    ['proxy %n %h %%h %r %p', 'proxy my-alias example.test %h bob 22'],
    ['proxy %h:%p -l %r', 'proxy example.test:22 -l bob'],
    ['proxy %%%n', 'proxy %my-alias']
  ])('expands %s the same for ssh2 and system ssh', (command, expanded) => {
    const key = sshRouteKey(routeWith(command), 'ssh2')
    expect(key).toBe(sshRouteKey(routeWith(command), 'openssh'))
    expect(key).toContain(`proxy-command:${expanded}`)
  })

  it.each([
    // An unknown token makes the route unknown on both sides.
    ['proxy %x', 'ssh2'],
    ['proxy %x', 'openssh'],
    // ssh2 shell-quotes what it inserts, so a token inside quotes would not mean the same there.
    ['proxy "%n"', 'ssh2']
  ] as const)('has no key for %s with the %s expander', (command, expander) => {
    expect(sshRouteKey(routeWith(command), expander)).toBe('')
  })

  it('keeps a quoted token for system ssh, which does not quote what it inserts', () => {
    expect(sshRouteKey(routeWith('proxy "%n"'), 'openssh')).toContain('proxy "my-alias"')
  })
})
