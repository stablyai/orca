import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  resolveProjectExecutionRuntime,
  type ProjectExecutionRuntimeResolution
} from '../../../../shared/execution-host/project-execution-runtime'
import { platformsByRepoId } from './resolved-worktree-scan-join'

const WSL_REPO_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\Projects\\app'
const realPlatform = process.platform

function repo(id: string, path: string, overrides: Partial<Repo> = {}): Repo {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: platformsByRepoId reads only id, path and host fields.
  return { id, path, displayName: id, badgeColor: '#000', addedAt: 0, ...overrides } as Repo
}

function windowsRuntime(projectRuntimePreference?: unknown): ProjectExecutionRuntimeResolution {
  return resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: 'project',
    projectRuntimePreference,
    globalWindowsRuntimeDefault: { kind: 'windows-host' },
    wslAvailable: true,
    availableWslDistros: ['Ubuntu']
  })
}

// worktree.ps sends this as terminalPlatform; the phone's resume check reads the WSL namespace from it.
describe('worktree terminal platform on a Windows host', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
  })

  it('reports a WSL-share repo as linux when only the global default says Windows', () => {
    const repos = [
      repo('wsl', WSL_REPO_PATH, { executionHostId: 'local' }),
      repo('legacy', WSL_REPO_PATH)
    ]
    const runtimes = new Map(repos.map((entry) => [entry.id, windowsRuntime()]))
    const platforms = platformsByRepoId(repos, runtimes)
    expect(platforms.get('wsl')).toBe('linux')
    expect(platforms.get('legacy')).toBe('linux')
  })

  it('reports a WSL-share repo outside any project as linux', () => {
    expect(platformsByRepoId([repo('wsl', WSL_REPO_PATH)], new Map()).get('wsl')).toBe('linux')
  })

  it('keeps a Windows-drive repo on win32', () => {
    const repos = [repo('native', 'C:\\Users\\ada\\app')]
    expect(platformsByRepoId(repos, new Map([['native', windowsRuntime()]])).get('native')).toBe(
      'win32'
    )
  })

  it('keeps a project override to the Windows host on a WSL-share repo', () => {
    const runtime = windowsRuntime({ kind: 'windows-host' })
    const platforms = platformsByRepoId([repo('wsl', WSL_REPO_PATH)], new Map([['wsl', runtime]]))
    expect(platforms.get('wsl')).toBe('win32')
  })

  it('keeps a project WSL override on a Windows-drive repo', () => {
    const runtime = windowsRuntime({ kind: 'wsl', distro: 'Ubuntu' })
    const platforms = platformsByRepoId([repo('w', 'C:\\app')], new Map([['w', runtime]]))
    expect(platforms.get('w')).toBe('linux')
  })

  it('leaves SSH repos on their remote path family', () => {
    const repos = [
      repo('ssh-win', 'C:\\remote\\app', { connectionId: 'box' }),
      repo('ssh-posix', '/srv/app', { connectionId: 'box' })
    ]
    const platforms = platformsByRepoId(repos, new Map())
    expect(platforms.get('ssh-win')).toBe('win32')
    expect(platforms.get('ssh-posix')).toBe('linux')
  })
})
