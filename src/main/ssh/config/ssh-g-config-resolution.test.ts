import { expect, it } from 'vitest'
import { sshGArgsForHost } from './ssh-g-config-resolution'

it('passes an explicit manual login to OpenSSH config resolution', async () => {
  const host = 'build.example.com'
  const manual = { source: 'manual', host, configHost: host, username: 'deploy' } as const

  // Why: a divergent HOME can prepend -F and its config path.
  expect((await sshGArgsForHost(host, manual)).slice(-5)).toEqual([
    '-G',
    '-l',
    'deploy',
    '--',
    host
  ])
  expect((await sshGArgsForHost(host, { ...manual, source: 'ssh-config' })).slice(-3)).toEqual([
    '-G',
    '--',
    host
  ])
  expect((await sshGArgsForHost(host, { ...manual, username: '  ' })).slice(-3)).toEqual([
    '-G',
    '--',
    host
  ])
})
