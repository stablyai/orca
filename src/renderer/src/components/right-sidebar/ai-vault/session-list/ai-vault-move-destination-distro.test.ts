import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '@/store/types'
import { worktreeMoveWslDistroFrom } from './ai-vault-move-destination-distro'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ repos: [] }) } }))

const WSL = { wslAvailable: true, availableWslDistros: ['Ubuntu', 'Debian'] }
const SHARE_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'

function repo(path: string): Repo {
  return { id: 'repo-1', path, displayName: 'app', badgeColor: '#000', addedAt: 1 }
}

function project(preference?: Project['localWindowsRuntimePreference']): Project {
  return {
    id: 'project-1',
    displayName: 'app',
    badgeColor: '#000',
    sourceRepoIds: ['repo-1'],
    createdAt: 1,
    updatedAt: 1,
    ...(preference ? { localWindowsRuntimePreference: preference } : {})
  }
}

function state(
  repoPath: string,
  preference: Project['localWindowsRuntimePreference'] | undefined,
  globalDefault: NonNullable<AppState['settings']>['localWindowsRuntimeDefault']
): Pick<AppState, 'projects' | 'settings' | 'repos'> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only localWindowsRuntimeDefault from settings.
  const settings = { localWindowsRuntimeDefault: globalDefault } as AppState['settings']
  return { repos: [repo(repoPath)], projects: [project(preference)], settings }
}

const WORKTREE = 'repo-1::/wt'

describe('worktreeMoveWslDistroFrom', () => {
  it('reads no distro from a WSL-share path when the project has no runtime and the default is Windows', () => {
    const inputs = state(SHARE_PATH, undefined, { kind: 'windows-host' })
    expect(worktreeMoveWslDistroFrom(inputs, WORKTREE, 'win32', WSL)).toBeNull()
  })

  it("uses the project's own WSL runtime", () => {
    const inputs = state(SHARE_PATH, { kind: 'wsl', distro: 'Ubuntu' }, { kind: 'windows-host' })
    expect(worktreeMoveWslDistroFrom(inputs, WORKTREE, 'win32', WSL)).toBe('Ubuntu')
  })

  it('uses the global WSL default when the project has no runtime', () => {
    const inputs = state('C:\\src\\app', undefined, { kind: 'wsl', distro: 'Debian' })
    expect(worktreeMoveWslDistroFrom(inputs, WORKTREE, 'win32', WSL)).toBe('Debian')
  })

  it("keeps a WSL-share repo's own distro when the runtime names another", () => {
    const inputs = state(SHARE_PATH, { kind: 'wsl', distro: 'Debian' }, { kind: 'windows-host' })
    expect(worktreeMoveWslDistroFrom(inputs, WORKTREE, 'win32', WSL)).toBe('Ubuntu')
  })

  it('gives no distro off Windows, or for a repo no project holds', () => {
    const inputs = state(SHARE_PATH, { kind: 'wsl', distro: 'Ubuntu' }, { kind: 'windows-host' })
    expect(worktreeMoveWslDistroFrom(inputs, WORKTREE, 'darwin', WSL)).toBeNull()
    expect(
      worktreeMoveWslDistroFrom({ ...inputs, projects: [] }, WORKTREE, 'win32', WSL)
    ).toBeNull()
  })
})
