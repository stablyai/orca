import { beforeEach, expect, it, vi } from 'vitest'
import { seedWslMappedDriveAnswers } from '../wsl/filesystem/wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { collectWslProjects, type WslUsageStore } from './wsl-usage-projects'
import { countUnmovableBridgeProjects } from './wsl-usage-unmovable-projects'

vi.mock('../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => false
}))

beforeEach(() => lastKnownWslMappedDrives.clear())

it('counts projects on a drive mapped into a distro as bridge projects, and names unknown drives', () => {
  seedWslMappedDriveAnswers([
    { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' },
    { letter: 'D', share: null, at: 1, lookup: 'read' },
    { letter: 'F', share: null, at: 1, lookup: 'failed' },
    { letter: 'G', share: null, at: 1 },
    { letter: 'Y', share: '\\\\wsl.localhost\\Ubuntu', at: 1 }
  ])
  const paths = {
    mapped: 'Z:\\home\\me\\app',
    windowsFolderOfMapped: 'Z:\\mnt\\c\\app',
    local: 'D:\\app',
    failed: 'F:\\app',
    savedByOlderBuild: 'G:\\app',
    mappedByOlderBuild: 'Y:\\home\\me\\old',
    neverAsked: 'Q:\\app'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the counts read only the catalog.
  const store = {
    getRepos: () => Object.entries(paths).map(([id, path]) => ({ id, path })),
    getProjects: () => [],
    getFolderWorkspaces: () => [],
    getProjectGroups: () => [],
    getAllWorktreeMeta: () => ({}),
    getSettings: () => ({})
  } as unknown as WslUsageStore

  expect(collectWslProjects(store, false, () => new Map(), null)).toEqual([
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu', bridge: 'unmoved' },
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu' },
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu', bridge: 'unmoved' }
  ])
  expect(countUnmovableBridgeProjects(store).unknownDrive).toBe(3)
})
