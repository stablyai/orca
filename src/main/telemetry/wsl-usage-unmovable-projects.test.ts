import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  rememberWslMappedDriveAbsent,
  seedWslMappedDriveAnswers
} from '../wsl/filesystem/wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import type { WslUsageStore } from './wsl-usage-projects'
import { countUnmovableBridgeProjects } from './wsl-usage-unmovable-projects'

vi.mock('../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => false
}))

const count = (
  repos: Record<string, object>,
  worktrees: string[] = [],
  folders: (string | object)[] = [],
  workspaceDir = 'C:\\orca',
  projects: object[] = []
): object => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the counts read only these rows.
  const store = {
    getRepos: () => Object.entries(repos).map(([id, repo]) => ({ id, ...repo })),
    getFolderWorkspaces: () =>
      folders.map((row, i) =>
        typeof row === 'string' ? { id: row, folderPath: row } : { id: `folder-${i}`, ...row }
      ),
    getProjectGroups: () => [],
    getProjects: () => projects,
    getAllWorktreeMeta: () => Object.fromEntries(worktrees.map((id) => [id, {}])),
    getSettings: () => ({ workspaceDir })
  } as unknown as WslUsageStore
  return countUnmovableBridgeProjects(store)
}

afterEach(() => vi.restoreAllMocks())
beforeEach(() => {
  lastKnownWslMappedDrives.clear()
  seedWslMappedDriveAnswers([
    { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' },
    { letter: 'D', share: null, at: 1, lookup: 'read' }
  ])
})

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
  ).toMatchObject({ windowsDrive: 3, distroWorktrees: 0 })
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
  ).toMatchObject({ windowsDrive: 0, distroWorktrees: 4 })
})

it('takes the shared workspace folder for Git repos without a location of their own', () => {
  const shared = '\\\\wsl.localhost\\Ubuntu\\home\\me\\trees'
  const repos = {
    git: { path: 'C:\\a' },
    ownLocation: { path: 'C:\\b', worktreeBasePath: 'C:\\trees' },
    folder: { path: 'C:\\c', kind: 'folder' }
  }
  expect(count(repos, [], ['C:\\notes'], shared)).toMatchObject({ distroWorktrees: 1 })
})

it('names projects with any folder on an unknown or missing drive, each once', () => {
  rememberWslMappedDriveAbsent('M', 1)
  expect(
    count(
      {
        location: { path: 'C:\\a', worktreeBasePath: 'Y:\\trees' },
        worktree: { path: 'D:\\b' },
        missing: { path: 'M:\\c' },
        missingWorktree: { path: 'C:\\d' },
        known: { path: 'D:\\e', worktreeBasePath: 'D:\\trees' },
        inDistro: { path: 'Z:\\home\\me\\f', worktreeBasePath: 'Y:\\trees' }
      },
      ['location::Y:\\trees\\one', 'worktree::Y:\\trees\\two', 'missingWorktree::M:\\trees\\d'],
      ['Y:\\notes', 'M:\\notes', 'D:\\notes']
    )
  ).toMatchObject({ windowsDrive: 0, distroWorktrees: 0, unknownDrive: 3, missingDrive: 3 })
})

it.each([
  ['moved to a WSL host', { orcadRetained: { migrationId: 'm', environmentId: 'e' } }],
  ['on another host', { executionHostId: 'ssh:box' }]
])('leaves out repos and folder workspaces %s', (_name, mark) => {
  rememberWslMappedDriveAbsent('M', 1)
  const throughDistro = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\app'
  const paths = [throughDistro, 'Y:\\app', 'M:\\app']
  expect(
    count(
      {
        ...Object.fromEntries(paths.map((path) => [path, { path, ...mark }])),
        worktree: { path: 'C:\\a', ...mark }
      },
      ['worktree::\\\\wsl.localhost\\Ubuntu\\home\\me\\one'],
      paths.map((folderPath) => ({ folderPath, ...mark }))
    )
  ).toEqual({
    windowsDrive: 0,
    distroWorktrees: 0,
    distroLocationOnly: 0,
    distroWorktreesDriveMove: 0,
    unknownDrive: 0,
    missingDrive: 0
  })
})

it('tells a worktree in a distro from only the place for new ones, and which the drive move takes', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const trees = '\\\\wsl.localhost\\Ubuntu\\home\\me\\trees'
  const wsl = { kind: 'wsl', distro: 'Ubuntu' }
  expect(
    count(
      {
        locationOnly: { path: 'C:\\a', worktreeBasePath: trees },
        onWindows: { path: 'C:\\b', worktreeBasePath: trees },
        inWsl: { path: 'C:\\c' }
      },
      [`onWindows::${trees}\\b`, `inWsl::${trees}\\c`],
      [],
      undefined,
      [{ id: 'p', sourceRepoIds: ['inWsl'], localWindowsRuntimePreference: wsl }]
    )
  ).toMatchObject({ distroWorktrees: 3, distroLocationOnly: 1, distroWorktreesDriveMove: 1 })
})
