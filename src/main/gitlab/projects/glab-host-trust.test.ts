import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const glabMock = vi.hoisted(() => vi.fn())
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glabMock
}))

import { _resetKnownHostsCache } from './gitlab-known-host-probe'
import { resolveAuthorizedGlabHost } from './glab-host-trust'
import { getWorkItemByProjectRef } from '../work-items/work-item-queries'

describe('glab host trust', () => {
  const originalGitLabHost = process.env.GITLAB_HOST

  beforeEach(() => {
    _resetKnownHostsCache()
    glabMock.mockReset()
    delete process.env.GITLAB_HOST
  })

  afterEach(() => {
    if (originalGitLabHost === undefined) {
      delete process.env.GITLAB_HOST
    } else {
      process.env.GITLAB_HOST = originalGitLabHost
    }
    _resetKnownHostsCache()
  })

  it('refuses untrusted ported and portless hosts without invoking glab api', async () => {
    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          stdout: 'gitlab.corp\n  ✓ Logged in to gitlab.corp as alice (keyring)\n',
          stderr: ''
        }
      }
      if (args[0] === 'config' && args[1] === 'get' && args[2] === 'host') {
        return { stdout: 'gitlab.corp\n', stderr: '' }
      }
      throw new Error(`unexpected glab call: ${args.join(' ')}`)
    })

    expect(
      await getWorkItemByProjectRef(
        '/repo',
        { host: 'attacker.example:8443', path: 'a/b' },
        1,
        'issue'
      )
    ).toBeNull()
    expect(
      await getWorkItemByProjectRef('/repo', { host: 'attacker.example', path: 'a/b' }, 1, 'issue')
    ).toBeNull()
    // Port mismatch on a configured host must also be refused.
    expect(await resolveAuthorizedGlabHost('gitlab.corp:9999')).toBeNull()
    expect(glabMock.mock.calls.some((call) => call[0]?.[0] === 'api')).toBe(false)
  })

  it('allows configured hosts, web-origin ports, and env-only GITLAB_HOST setups', async () => {
    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          stdout: [
            'plain.example',
            '  ✓ Logged in to plain.example as alice (keyring)',
            '  ✓ REST API Endpoint: http://plain.example:8080/api/v4/'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args[0] === 'config' && args[1] === 'get' && args[2] === 'host') {
        return { stdout: '', stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })

    expect(await resolveAuthorizedGlabHost('plain.example')).toBe('plain.example')
    expect(await resolveAuthorizedGlabHost('plain.example:8080')).toBe('plain.example')

    process.env.GITLAB_HOST = 'https://env-only.example:8443'
    expect(await resolveAuthorizedGlabHost('env-only.example:8443')).toBe('env-only.example:8443')
  })

  it('allows a stored login besides the default host, but never offers it an environment token', async () => {
    let envToken = ''
    const storedLogins = ['gitlab.com', 'ported.example:8443']
    const contacted: string[] = []
    glabMock.mockImplementation(async (args: string[]) => {
      const command = args.join(' ')
      if (command === 'config get host') {
        return { stdout: 'gitlab.corp\n', stderr: '' }
      }
      if (command.startsWith('config get token')) {
        return { stdout: `${envToken}\n`, stderr: '' }
      }
      const host = args[2]?.replace('--hostname=', '') ?? 'gitlab.corp'
      contacted.push(host)
      const login =
        host === 'gitlab.corp' || storedLogins.includes(host)
          ? `  ✓ Logged in to ${host} as alice (config)`
          : '  ! No token found (checked config file, keyring, and environment variables).'
      return { stdout: `${host}\n${login}\n`, stderr: '' }
    })

    envToken = 'corp-token'
    expect(await resolveAuthorizedGlabHost('gitlab.com')).toBeNull()
    expect(await resolveAuthorizedGlabHost('ported.example:8443')).toBeNull()
    expect(contacted).toEqual(['gitlab.corp'])

    _resetKnownHostsCache()
    envToken = ''
    expect(await resolveAuthorizedGlabHost('gitlab.com')).toBe('gitlab.com')
    expect(await resolveAuthorizedGlabHost('ported.example:8443')).toBe('ported.example:8443')
    expect(await resolveAuthorizedGlabHost('ported.example:9999')).toBeNull()
  })
})
