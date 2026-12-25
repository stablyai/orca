import { expect, it } from 'vitest'
import { seedWslMappedDriveAnswers } from '../wsl/filesystem/wsl-mapped-drive-last-known'
import type { WslUsageStore } from './wsl-usage-projects'
import { countUnmovableBridgeProjects } from './wsl-usage-unmovable-projects'

const count = (
  repos: Record<string, object>,
  worktrees: string[] = [],
  folders: string[] = []
): object => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the counts read only these rows.
  const store = {
    getRepos: () => Object.entries(repos).map(([id, repo]) => ({ id, ...repo })),
    getFolderWorkspaces: () => folders.map((folderPath) => ({ id: folderPath, folderPath })),
    getProjectGroups: () => [],
    getAllWorktreeMeta: () => Object.fromEntries(worktrees.map((id) => [id, {}]))
  } as unknown as WslUsageStore
  return countUnmovableBridgeProjects(store)
}

seedWslMappedDriveAnswers([
  { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' }
])

it('counts Windows drives opened through a distro, also on a mapped drive', () => {
  expect(
    count(
      {
        unc: { path: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\app' },
        mapped: { path: 'Z:\\mnt\\d\\app' },
        movable: { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' },
        windows: { path: 'C:\\app' },
        otherHost: { path: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\b', executionHostId: 'ssh:box' }
      },
      [],
      ['\\\\wsl$\\Ubuntu\\mnt\\c\\notes']
    )
  ).toEqual({ windowsDrive: 3, distroWorktrees: 0 })
})

it('counts a Windows repo once when its worktrees, or the place for new ones, are reached through a distro', () => {
  expect(
    count(
      {
        location: { path: 'C:\\a', worktreeBasePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\trees' },
        mappedLocation: { path: 'C:\\b', worktreeBasePath: 'Z:\\home\\me\\trees' },
        worktree: { path: 'C:\\c' },
        throughDrive: { path: 'C:\\f' },
        windowsOnly: { path: 'C:\\d', worktreeBasePath: 'C:\\trees' },
        inDistro: { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\e' }
      },
      [
        'worktree::\\\\wsl.localhost\\Ubuntu\\home\\me\\one',
        'worktree::\\\\wsl.localhost\\Ubuntu\\home\\me\\two',
        'windowsOnly::C:\\trees\\d',
        'throughDrive::\\\\wsl.localhost\\Ubuntu\\mnt\\c\\trees\\d',
        'inDistro::\\\\wsl.localhost\\Ubuntu\\home\\me\\e2'
      ]
    )
  ).toEqual({ windowsDrive: 0, distroWorktrees: 4 })
})
