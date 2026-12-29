import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoLocalPathOpenOwner,
  openRepoFolderInFileManager,
  resolveRepoFolderOpenTarget
} from './repo-header-open-folder'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/workspace/app',
    displayName: 'app',
    badgeColor: '',
    addedAt: 1,
    ...overrides
  }
}

const openDirectory = vi.fn(async () => ({ ok: true as const }))

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
  vi.stubGlobal('window', {
    location: { pathname: '/index.html' },
    api: { shell: { openDirectory } }
  })
  registerWindowsPathAccessEnvironments(() => [
    {
      id: 'wsl-env',
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
    },
    { id: 'srv' }
  ])
})

afterEach(() => {
  registerWindowsPathAccessEnvironments(() => [])
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('resolveRepoFolderOpenTarget', () => {
  it.each([
    ['local git repo', makeRepo({ kind: 'git', path: 'C:\\code\\app' })],
    ['local default-kind repo', makeRepo({ path: 'C:\\code\\app' })],
    ['local folder project', makeRepo({ kind: 'folder', path: 'C:\\code\\notes' })]
  ])('allows %s on desktop', async (_, repo) => {
    const target = resolveRepoFolderOpenTarget(repo)
    expect(target).toEqual({
      blocked: false,
      repo,
      owner: 'local',
      path: repo.path
    })

    await openRepoFolderInFileManager(repo)
    expect(openDirectory).toHaveBeenCalledWith(repo.path, 'local')
  })

  it('allows a WSL project on Windows desktop and blocks it off Windows', async () => {
    const wslRepo = makeRepo({
      id: 'wsl-repo',
      path: '/home/me/app',
      executionHostId: 'runtime:wsl-env',
      connectionId: null
    })

    expect(resolveRepoFolderOpenTarget(wslRepo)).toEqual({
      blocked: false,
      repo: wslRepo,
      owner: 'runtime:wsl-env',
      path: '/home/me/app'
    })
    await openRepoFolderInFileManager(wslRepo)
    expect(openDirectory).toHaveBeenCalledWith('/home/me/app', 'runtime:wsl-env')

    vi.stubGlobal('navigator', { userAgent: 'Macintosh; Intel Mac OS X 10_15_7' })
    expect(resolveRepoFolderOpenTarget(wslRepo).blocked).toBe(true)
  })

  it.each([
    ['legacy SSH repo', makeRepo({ connectionId: 'box' }), 'ssh:box'],
    ['explicit SSH host repo', makeRepo({ executionHostId: 'ssh:box' }), 'ssh:box'],
    ['paired server repo', makeRepo({ executionHostId: 'runtime:srv' }), 'runtime:srv'],
    [
      'nested SSH behind WSL host',
      makeRepo({ executionHostId: 'runtime:wsl-env', connectionId: 'box' }),
      'unresolved'
    ]
  ])('blocks %s', async (_, repo, expectedOwner) => {
    expect(getRepoLocalPathOpenOwner(repo)).toBe(expectedOwner)
    expect(resolveRepoFolderOpenTarget(repo)).toMatchObject({
      blocked: true,
      owner: expectedOwner
    })

    await openRepoFolderInFileManager(repo)
    expect(openDirectory).not.toHaveBeenCalled()
  })

  it('blocks even local repos on the web client', async () => {
    vi.stubGlobal('window', {
      __ORCA_WEB_CLIENT__: true,
      location: { pathname: '/web-index.html' },
      api: { shell: { openDirectory } }
    })
    const localRepo = makeRepo({ path: 'C:\\code\\app' })
    expect(resolveRepoFolderOpenTarget(localRepo).blocked).toBe(true)

    await openRepoFolderInFileManager(localRepo)
    expect(openDirectory).not.toHaveBeenCalled()
  })

  it('blocks repos with an empty path', () => {
    expect(resolveRepoFolderOpenTarget(makeRepo({ path: '   ' })).blocked).toBe(true)
  })

  it('selects a local copy over WSL when a merged header primary repo is remote', () => {
    const remoteRepo = makeRepo({ id: 'r-srv', path: '/srv/app', executionHostId: 'runtime:srv' })
    const wslRepo = makeRepo({
      id: 'r-wsl',
      path: '/home/me/app',
      executionHostId: 'runtime:wsl-env'
    })
    const localRepo = makeRepo({ id: 'r-local', path: 'C:\\code\\app', executionHostId: 'local' })
    const hostRepos = new Map<string, Repo>([
      ['runtime:srv', remoteRepo],
      ['runtime:wsl-env', wslRepo],
      ['local', localRepo]
    ])

    expect(resolveRepoFolderOpenTarget(remoteRepo, hostRepos)).toEqual({
      blocked: false,
      repo: localRepo,
      owner: 'local',
      path: 'C:\\code\\app'
    })
  })

  it('falls back to a Windows-reachable WSL copy when a merged header has no local copy', () => {
    const sshRepo = makeRepo({ id: 'r-ssh', path: '/box/app', executionHostId: 'ssh:box' })
    const wslRepo = makeRepo({
      id: 'r-wsl',
      path: '/home/me/app',
      executionHostId: 'runtime:wsl-env'
    })
    const hostRepos = new Map<string, Repo>([
      ['ssh:box', sshRepo],
      ['runtime:wsl-env', wslRepo]
    ])

    expect(resolveRepoFolderOpenTarget(sshRepo, hostRepos)).toEqual({
      blocked: false,
      repo: wslRepo,
      owner: 'runtime:wsl-env',
      path: '/home/me/app'
    })
  })

  it('keeps an openable primary repo in a merged header', () => {
    const wslRepo = makeRepo({
      id: 'r-wsl',
      path: '/home/me/app',
      executionHostId: 'runtime:wsl-env'
    })
    const localRepo = makeRepo({ id: 'r-local', path: 'C:\\code\\app', executionHostId: 'local' })
    const hostRepos = new Map<string, Repo>([
      ['runtime:wsl-env', wslRepo],
      ['local', localRepo]
    ])

    expect(resolveRepoFolderOpenTarget(wslRepo, hostRepos)).toEqual({
      blocked: false,
      repo: wslRepo,
      owner: 'runtime:wsl-env',
      path: '/home/me/app'
    })
  })

  it('stays blocked when every copy in a merged header is remote', () => {
    const sshRepo = makeRepo({ id: 'r-ssh', path: '/box/app', executionHostId: 'ssh:box' })
    const srvRepo = makeRepo({ id: 'r-srv', path: '/srv/app', executionHostId: 'runtime:srv' })
    const hostRepos = new Map<string, Repo>([
      ['ssh:box', sshRepo],
      ['runtime:srv', srvRepo]
    ])

    expect(resolveRepoFolderOpenTarget(sshRepo, hostRepos)).toMatchObject({
      blocked: true,
      repo: sshRepo,
      owner: 'ssh:box'
    })
  })
})
