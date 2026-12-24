import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Project } from '../../../shared/project/project-types'
import {
  getLocalProjectWorktreeGitOptions,
  getWorktreeCreationMirrorDistro,
  getWorktreeMirrorDistro
} from './project-runtime-git-options'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-path-blocked-distro'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'

const { runningStateMock } = vi.hoisted(() => ({ runningStateMock: vi.fn() }))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: runningStateMock,
  wasWslDistroWokenSince: () => false
}))

const originalPlatform = process.platform

function storeWith(repo: Repo) {
  return {
    getProjects: (): Project[] => [
      {
        id: 'project-1',
        displayName: 'proj',
        badgeColor: '#000000',
        sourceRepoIds: [repo.id],
        createdAt: 0,
        updatedAt: 0
      }
    ],
    getRepo: () => repo,
    getSettings: () => ({
      localWindowsRuntimeDefault: { kind: 'wsl' as const, distro: 'Ubuntu' }
    })
  }
}

function repoAt(path: string): Repo {
  return { id: 'repo-1', path, displayName: 'proj', badgeColor: '#000000', addedAt: 0, kind: 'git' }
}

describe('getLocalProjectWorktreeGitOptions with a WSL default runtime', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
  })

  it("names the share's own distro, not the default, for a checkout in another distro", () => {
    const repo = repoAt('\\\\wsl.localhost\\Debian\\home\\me\\proj')

    expect(getLocalProjectWorktreeGitOptions(storeWith(repo), repo)).toEqual({
      wslDistro: 'Debian'
    })
  })

  it("does not gate another distro's checkout on the stopped default distro", async () => {
    const repo = repoAt('\\\\wsl.localhost\\Debian\\home\\me\\proj')
    runningStateMock.mockImplementation(async (distro: string) =>
      distro === 'Debian' ? 'running' : 'stopped'
    )
    const { wslDistro } = getLocalProjectWorktreeGitOptions(storeWith(repo), repo)

    await expect(blockedWslDistroForPath(repo.path, wslDistro)).resolves.toBeNull()
    expect(runningStateMock).not.toHaveBeenCalledWith('Ubuntu', expect.anything())
  })

  it("keeps the runtime's spelling for its own share spelled in other case", () => {
    const repo = repoAt('\\\\wsl$\\ubuntu\\home\\me\\proj')

    expect(getLocalProjectWorktreeGitOptions(storeWith(repo), repo)).toEqual({
      wslDistro: 'Ubuntu'
    })
  })

  it('places new worktrees on Windows while the bridge is offline, keeping existing roots in WSL', () => {
    const repo = repoAt('C:\\code\\proj')
    noteWslBridgeOffline(true)
    try {
      expect(getWorktreeCreationMirrorDistro(storeWith(repo), repo)).toBeUndefined()
      expect(getWorktreeMirrorDistro(storeWith(repo), repo)).toBe('Ubuntu')
    } finally {
      resetWslBridgeOfflineForTests()
    }
    expect(getWorktreeCreationMirrorDistro(storeWith(repo), repo)).toBe('Ubuntu')
  })

  it('runs a Windows-drive checkout in the default distro', () => {
    const repo = repoAt('C:\\code\\proj')

    expect(getLocalProjectWorktreeGitOptions(storeWith(repo), repo)).toEqual({
      wslDistro: 'Ubuntu'
    })
  })
})
