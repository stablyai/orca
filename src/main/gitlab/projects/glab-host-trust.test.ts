import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const glabMock = vi.hoisted(() => vi.fn())
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glabMock
}))

import { _resetKnownHostsCache, glabRunKey } from './gitlab-known-host-probe'
import { resolveAuthorizedGlabHost, resolveAuthorizedGlabProjectRef } from './glab-host-trust'
import { isGlabConfiguredForRemoteHost } from './glab-remote-host-login'
import { glabRepoFlag, stopNamingGitLabCom } from './ssh-aliased-glab-hosts'
import { glabHostnameArgs, glabProjectExecOptions } from './gitlab-project-ref-resolution'
import { getWorkItemByProjectRef } from '../work-items/work-item-queries'
import { fetchAllGitLabPages } from '../requests/gitlab-paginated-list'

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
    vi.restoreAllMocks()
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

    process.env.GITLAB_HOST = 'http://env-only.example:443'
    expect(await resolveAuthorizedGlabHost('env-only.example:443')).toBe('env-only.example:443')
    expect(await resolveAuthorizedGlabHost('attacker.example:443')).toBeNull()
  })

  it('pins a cross-host override for API and repo commands only in its authorized context', async () => {
    // Named login pins intentionally outlive the host cache.
    stopNamingGitLabCom(glabRunKey('/repo', null, {}))
    glabMock.mockResolvedValue({
      stdout: [
        'gitlab.corp',
        '  ✓ Logged in to gitlab.corp as alice (keyring)',
        'gitlab.com',
        '  ✓ Logged in to gitlab.com as alice (keyring)'
      ].join('\n'),
      stderr: ''
    })
    const input = { host: 'gitlab.com', path: 'team/repo' }
    const project = await resolveAuthorizedGlabProjectRef('/repo', input)
    if (!project) {
      throw new Error('expected configured project')
    }
    expect(glabHostnameArgs(project, '/repo', null, {})).toEqual(['--hostname', 'gitlab.com'])
    expect(glabRepoFlag(project, glabRunKey('/repo', null, {}))).toBe(
      'https://gitlab.com/team/repo'
    )
    expect(glabProjectExecOptions('/repo', project).env?.GITLAB_HOST).toBe('gitlab.com')
    expect(glabHostnameArgs(input, '/repo', null, {})).toEqual([])
    expect(glabHostnameArgs(project, '/repo', null, { wslDistro: 'Ubuntu' })).toEqual([])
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
    // Naming the host in a distro would send it that distro's own environment token.
    const project = { host: 'gitlab.com', path: 'team/repo' }
    const pinned = ['--hostname', 'gitlab.com']
    expect(glabHostnameArgs(project, 'C:\\repo', null, {})).toEqual(pinned)
    expect(glabHostnameArgs(project, 'C:\\repo', null, { wslDistro: 'Ubuntu' })).toEqual([])
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const wslRepo = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'
    expect(glabHostnameArgs(project, wslRepo, null, {})).toEqual([])
    expect(await resolveAuthorizedGlabProjectRef(wslRepo, project)).toBeNull()
    expect(await resolveAuthorizedGlabProjectRef('C:\\repo', project)).toEqual(project)
  })

  it('never sends an environment token to an unverified portless remote, and remembers the miss', async () => {
    glabMock.mockImplementation(async (args: string[]) => {
      if (args.join(' ').startsWith('config get token')) {
        return { stdout: 'env-token\n', stderr: '' }
      }
      throw new Error(`unexpected glab call: ${args.join(' ')}`)
    })

    const remote = { host: 'attacker.example' }
    expect(await isGlabConfiguredForRemoteHost({ cwd: '/repo' }, remote)).toBe(false)
    expect(glabMock.mock.calls.some(([args]) => args[0] === 'auth')).toBe(false)
    const spawned = glabMock.mock.calls.length
    expect(await isGlabConfiguredForRemoteHost({ cwd: '/repo' }, remote)).toBe(false)
    expect(glabMock).toHaveBeenCalledTimes(spawned)
  })

  it('does not restore a login that a reset cleared while glab was still answering', async () => {
    const answers: (() => void)[] = []
    let loggedIn = true
    glabMock.mockImplementation(async (args: string[]) => {
      const command = args.join(' ')
      if (command === 'auth status --hostname=ported.example:8443') {
        return { stdout: '  ✓ Logged in to ported.example:8443 as alice (config)\n', stderr: '' }
      }
      if (command !== 'auth status --hostname=gitlab.com') {
        return { stdout: command === 'auth status' ? 'gitlab.corp\n' : '', stderr: '' }
      }
      const stdout = loggedIn ? '  ✓ Logged in to gitlab.com as alice (config)\n' : 'gitlab.com\n'
      await new Promise<void>((resolve) => answers.push(resolve))
      return { stdout, stderr: '' }
    })

    expect(await resolveAuthorizedGlabHost('ported.example:8443')).toBe('ported.example:8443')
    const authorized = resolveAuthorizedGlabHost('gitlab.com')
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    loggedIn = false
    _resetKnownHostsCache()
    // A call that was already allowed must still name its host, or glab writes to its default host.
    expect(glabHostnameArgs({ host: 'ported.example:8443' }, '/repo', null, {})).toEqual([
      '--hostname',
      'ported.example:8443'
    ])
    answers[0]()
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[1]()
    expect(await authorized).toBeNull()
  })

  it('isolates in-flight default-host lookups across contexts and clears them on settlement', async () => {
    let nativeHost = 'native-first.example'
    glabMock.mockImplementation(
      async (
        args: string[],
        options?: { wslDistro?: string; allowDefaultWslFallback?: boolean }
      ) => {
        await new Promise<void>((resolve) => setImmediate(resolve))
        const command = args.join(' ')
        if (command === 'auth status') {
          return { stdout: 'gitlab.corp\n', stderr: '' }
        }
        if (command === 'config get host') {
          if (options?.wslDistro === 'Ubuntu') {
            return { stdout: 'wsl.example\n', stderr: '' }
          }
          if (options?.allowDefaultWslFallback === undefined) {
            return { stdout: 'ssh.example\n', stderr: '' }
          }
          return { stdout: `${nativeHost}\n`, stderr: '' }
        }
        return { stdout: 'corp-token\n', stderr: '' }
      }
    )

    const [nativeFirst, nativeSecond, wslHit, wslMiss, sshHit] = await Promise.all([
      resolveAuthorizedGlabHost('native-first.example'),
      resolveAuthorizedGlabHost('native-first.example'),
      resolveAuthorizedGlabHost('wsl.example', null, { wslDistro: 'Ubuntu' }),
      resolveAuthorizedGlabHost('native-first.example', null, { wslDistro: 'Ubuntu' }),
      resolveAuthorizedGlabHost('ssh.example', 'ssh-1')
    ])
    expect([nativeFirst, nativeSecond, wslHit, wslMiss, sshHit]).toEqual([
      'native-first.example',
      'native-first.example',
      'wsl.example',
      null,
      'ssh.example'
    ])
    const configHostCalls = () =>
      glabMock.mock.calls.filter(([args]) => args.join(' ') === 'config get host').length
    expect(configHostCalls()).toBe(3)

    // Once settled, a subsequent lookup reads the updated default host fresh.
    nativeHost = 'native-updated.example'
    expect(await resolveAuthorizedGlabHost('native-updated.example')).toBe('native-updated.example')
    expect(configHostCalls()).toBe(4)
  })

  it('re-evaluates glabHostnameArgs on later pages when stopNamingGitLabCom fires mid-list', async () => {
    let envToken = ''
    const localGitOptions = { wslDistro: 'Ubuntu' }
    const project = { host: 'gitlab.com', path: 'team/repo' }
    const apiCalls: string[][] = []

    glabMock.mockImplementation(async (args: string[]) => {
      const command = args.join(' ')
      if (command === 'auth status') {
        return { stdout: 'gitlab.corp\n', stderr: '' }
      }
      if (command === 'config get host') {
        return { stdout: 'gitlab.corp\n', stderr: '' }
      }
      if (command.startsWith('config get token')) {
        return { stdout: `${envToken}\n`, stderr: '' }
      }
      if (command === 'auth status --hostname=gitlab.com') {
        return { stdout: 'gitlab.com\n  ✓ Logged in to gitlab.com as alice (config)\n', stderr: '' }
      }
      if (args[0] === 'api') {
        apiCalls.push(args)
        const endpoint = args.at(-1) ?? ''
        if (endpoint.endsWith('&page=1')) {
          envToken = 'corp-token'
          _resetKnownHostsCache()
          expect(await resolveAuthorizedGlabHost('gitlab.com', null, localGitOptions)).toBeNull()
          return {
            stdout: 'HTTP/1.1 200 OK\r\nX-Next-Page: 2\r\n\r\n[{"id":1}]',
            stderr: ''
          }
        }
        if (endpoint.endsWith('&page=2')) {
          return {
            stdout: 'HTTP/1.1 200 OK\r\nX-Next-Page: 3\r\n\r\n[{"id":2}]',
            stderr: ''
          }
        }
        return {
          stdout: 'HTTP/1.1 200 OK\r\nX-Next-Page: \r\n\r\n[{"id":3}]',
          stderr: ''
        }
      }
      throw new Error(`unexpected glab call: ${command}`)
    })

    expect(await resolveAuthorizedGlabHost('gitlab.com', null, localGitOptions)).toBe('gitlab.com')

    const items = await fetchAllGitLabPages<{ id: number }>(
      '/repo',
      project,
      'projects/team%2Frepo/labels',
      null,
      localGitOptions
    )

    expect(items).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    expect(apiCalls).toHaveLength(3)
    expect(apiCalls[0]).toContain('--hostname')
    expect(apiCalls[0]).toContain('gitlab.com')
    expect(apiCalls[1]).not.toContain('--hostname')
    expect(apiCalls[2]).not.toContain('--hostname')
  })
})
